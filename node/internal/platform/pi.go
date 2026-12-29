package platform

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"time"
)

type piResponse struct {
	data map[string]any
	err  error
}

type piPending struct {
	command string
	ch      chan piResponse
}

// Pi is controlled through its documented JSONL RPC mode, not a model API.
type Pi struct {
	historicalModel string
	modelFallbackState
	defaultConfig NativeConfigResult
	modelDefaults map[string]map[string]string
	defaultSchema []NativeConfigOption
	profile       HarnessConfig
	cwd           string
	emit          Emit
	mu            sync.Mutex
	wire          *Wire
	next          uint64
	pending       map[string]piPending
	turnDone      chan error
	legacyEnd     chan error
	runErr        error
	closed        bool
	failure       error
	options       SessionOptions
	confirmed     NativeConfigResult
}

func NewPi(profile HarnessConfig, cwd string, emit Emit) (Adapter, error) {
	if emit == nil {
		return nil, errors.New("Pi event sink is required")
	}
	return &Pi{profile: profile, cwd: cwd, emit: emit, pending: map[string]piPending{}}, nil
}

func (p *Pi) Open(ctx context.Context, resumeID string) (string, Capabilities, error) {
	if p.options.Fork != nil && resumeID != "" {
		return "", Capabilities{}, errors.New("Pi cannot fork and resume the same session")
	}
	startupTimeout, err := p.profile.startupTimeout()
	if err != nil {
		return "", Capabilities{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, startupTimeout)
	defer cancel()
	p.mu.Lock()
	if p.wire != nil || p.closed {
		p.mu.Unlock()
		return "", Capabilities{}, errors.New("Pi adapter already opened or closed")
	}
	p.mu.Unlock()
	w, err := StartWire(p.profile, p.cwd, p.onMessage, p.onExit)
	if err != nil {
		return "", Capabilities{}, err
	}
	p.mu.Lock()
	p.wire = w
	p.mu.Unlock()
	fail := func(err error) (string, Capabilities, error) { return "", Capabilities{}, errors.Join(err, p.Close()) }
	sourceID := resumeID
	if fork := p.options.Fork; fork != nil {
		sourceID = fork.nativeID
	}
	if sourceID != "" {
		if initial, readErr := p.call(ctx, "get_state", nil); readErr == nil {
			p.rememberPiDefault(initial)
		}
		if !filepath.IsAbs(sourceID) {
			return fail(errors.New("Pi native resume requires an absolute sessionFile path, not a session UUID"))
		}
		result, err := p.call(ctx, "switch_session", map[string]any{"sessionPath": sourceID})
		if err != nil {
			return fail(err)
		}
		if boolValue(result, "cancelled") {
			return fail(errors.New("Pi extension cancelled loading the native session"))
		}
	} else {
		result, err := p.call(ctx, "new_session", nil)
		if err != nil {
			return fail(err)
		}
		if boolValue(result, "cancelled") {
			return fail(errors.New("Pi extension cancelled creating a native session"))
		}
	}
	state, err := p.call(ctx, "get_state", nil)
	if err != nil {
		return fail(err)
	}
	if boolValue(state, "isStreaming") || boolValue(state, "isCompacting") {
		return fail(errors.New("Pi native session is busy after opening"))
	}
	if sourceID != "" && !sameDirectory(filepath.Clean(sourceID), filepath.Clean(stringValue(state, "sessionFile"))) {
		return fail(errors.New("Pi loaded a different native session identity"))
	}
	if fork := p.options.Fork; fork != nil {
		state, err = p.forkSession(ctx, fork)
		if err != nil {
			return fail(err)
		}
	}
	if sourceID == "" {
		p.rememberPiDefault(state)
	} else {
		p.recordPiConfirmedState(state)
		model := objectValue(state, "model")
		if provider, id := stringValue(model, "provider"), stringValue(model, "id"); provider != "" && id != "" {
			p.historicalModel = provider + "/" + id
		}
	}
	if sourceID == "" && p.options.ModelID != "" && p.defaultConfig.ModelID != "" && p.options.ModelID != p.defaultConfig.ModelID {
		if options, observed, err := p.nativeConfig(ctx); err == nil && observed == p.defaultConfig.ModelID {
			p.defaultSchema = catalogOptionDefaults(options, p.defaultConfig.ConfigOptions)
		}
	}
	if err := p.configureWithFallback(ctx, p.options.ModelID, p.options.ConfigOptions); err != nil {
		return fail(err)
	}
	id := stringValue(state, "sessionFile")
	canResume := id != ""
	if id == "" {
		id = stringValue(state, "sessionId")
	}
	if id == "" {
		return fail(errors.New("Pi did not return a native session identity"))
	}
	if resumeID != "" {
		if !p.options.SuppressReplay {
			messages, err := p.call(ctx, "get_messages", nil)
			if err != nil {
				return fail(err)
			}
			if values, ok := messages["messages"].([]any); ok {
				for _, raw := range values {
					message, _ := raw.(map[string]any)
					role := stringValue(message, "role")
					text := piText(message["content"])
					if text == "" {
						continue
					}
					kind := "assistant_message"
					if role == "user" {
						kind = "user_message"
					} else if role != "assistant" {
						continue
					}
					if err = p.publish(kind, text, piForkPoint(message, text)); err != nil {
						return fail(err)
					}
				}
			}
		}
	}
	canFork := canResume && filepath.IsAbs(id)
	return id, Capabilities{Prompt: true, Interrupt: true, Resume: canResume, Fork: canFork, ForkAt: canFork}, nil
}

func (p *Pi) call(ctx context.Context, command string, fields map[string]any) (map[string]any, error) {
	p.mu.Lock()
	p.next++
	id := fmt.Sprintf("pi-command-%d", p.next)
	ch := make(chan piResponse, 1)
	p.pending[id] = piPending{command: command, ch: ch}
	w := p.wire
	p.mu.Unlock()
	defer func() { p.mu.Lock(); delete(p.pending, id); p.mu.Unlock() }()
	if w == nil {
		return nil, errors.New("Pi RPC process is not open")
	}
	request := map[string]any{"type": command, "id": id}
	for key, value := range fields {
		request[key] = value
	}
	submitCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := w.sendContext(submitCtx, request); err != nil {
		return nil, err
	}
	select {
	case response := <-ch:
		return response.data, response.err
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-w.Done():
		return nil, &harnessExitError{w.diagnosticError(errors.New("Pi process disconnected before its command response"))}
	}
}

func (p *Pi) Prompt(ctx context.Context, text string) error {
	completion, err := p.StartPrompt(ctx, text)
	if err != nil {
		return err
	}
	return <-completion
}

// A Pi prompt response is a submission barrier, not the end of model work.
func (p *Pi) StartPrompt(ctx context.Context, text string) (<-chan error, error) {
	return p.startPromptInput(ctx, PromptInput{Text: text})
}
func (p *Pi) startPromptInput(ctx context.Context, input PromptInput) (<-chan error, error) {
	images, err := promptImages(input.Attachments)
	if err != nil {
		return nil, err
	}
	params := map[string]any{"message": attachedText(input.Text, input.Attachments, false)}
	if len(images) > 0 {
		params["images"] = images
	}
	p.mu.Lock()
	if p.closed || p.wire == nil {
		p.mu.Unlock()
		return nil, errors.New("Pi session is not open")
	}
	if p.failure != nil {
		err := p.failure
		p.mu.Unlock()
		return nil, err
	}
	if p.turnDone != nil {
		p.mu.Unlock()
		return nil, errors.New("Pi is already running a prompt")
	}
	done := make(chan error, 1)
	legacyEnd := make(chan error, 1)
	p.turnDone = done
	p.legacyEnd = legacyEnd
	p.runErr = nil
	w := p.wire
	p.mu.Unlock()
	cleanup := func() {
		p.mu.Lock()
		if p.turnDone == done {
			p.turnDone = nil
			p.legacyEnd = nil
		}
		p.mu.Unlock()
	}
	submitCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	result, err := p.call(submitCtx, "prompt", params)
	cancel()
	if err != nil {
		cleanup()
		return nil, err
	}
	completion := make(chan error, 1)
	disposition := stringValue(result, "disposition")
	if disposition == "handled" {
		cleanup()
		completion <- nil
		return completion, nil
	}
	// Pi added willRetry before agent_settled, and prompt dispositions
	// later still. Buffer old-style ends separately until we have the prompt
	// reply, since a fast run may end before the reply reaches this goroutine.
	if disposition != "" {
		legacyEnd = nil
	}
	go func() {
		var result error
		select {
		case result = <-done:
		case result = <-legacyEnd:
		case <-w.Done():
			result = &harnessExitError{w.diagnosticError(errors.New("Pi process disconnected before agent_settled"))}
		case <-ctx.Done():
			interruptCtx, interruptCancel := context.WithTimeout(context.Background(), 5*time.Second)
			result = errors.Join(ctx.Err(), p.Interrupt(interruptCtx))
			interruptCancel()
		}
		cleanup()
		completion <- result
	}()
	return completion, nil
}

func (p *Pi) Interrupt(ctx context.Context) error {
	p.mu.Lock()
	active := p.turnDone != nil
	p.mu.Unlock()
	if !active {
		return errNoActiveNativeTurn
	}
	_, err := p.call(ctx, "abort", nil)
	return err
}
func (p *Pi) Permission(context.Context, string, string) error {
	return errors.New("Pi RPC has no universal permission boundary; configure its local tool/extension policy")
}
func (p *Pi) Close() error {
	p.mu.Lock()
	p.closed = true
	w := p.wire
	p.mu.Unlock()
	if w != nil {
		return w.Close()
	}
	return nil
}
func (p *Pi) publish(kind, text string, data map[string]any) error {
	err := p.emit(kind, text, data)
	if err != nil {
		p.mu.Lock()
		p.failure = err
		done := p.turnDone
		p.mu.Unlock()
		if done != nil {
			select {
			case done <- err:
			default:
			}
		}
	}
	return err
}
func (p *Pi) onExit(err error) {
	p.mu.Lock()
	closed := p.closed
	done := p.turnDone
	if !closed {
		p.failure = fmt.Errorf("Pi process exited: %w", err)
	}
	p.mu.Unlock()
	if done != nil {
		select {
		case done <- fmt.Errorf("Pi process exited before run completion: %w", err):
		default:
		}
	}
	if !closed && classifyAccountFailure(err, "", false) == nil {
		_ = p.publish("error", "Pi process exited; reopen or resume its native session file.", map[string]any{"reason": "harness_exited"})
		_ = p.publish("status", "", map[string]any{"status": "interrupted", "reason": "harness_exited"})
	}
}

func (p *Pi) onMessage(message map[string]any) {
	switch stringValue(message, "type") {
	case "response":
		id, cmd := stringValue(message, "id"), stringValue(message, "command")
		success := boolValue(message, "success")
		var ch chan piResponse
		p.mu.Lock()
		if id != "" {
			ch = p.pending[id].ch
		} else if !success && (cmd != "" || len(p.pending) == 1) {
			// Pi can omit the request ID on failed responses.
			for _, entry := range p.pending {
				if cmd != "" && entry.command != cmd {
					continue
				}
				if ch != nil {
					ch = nil
					break
				}
				ch = entry.ch
			}
		}
		p.mu.Unlock()
		if ch != nil {
			response := piResponse{data: objectValue(message, "data")}
			if !success {
				detail := stringValue(message, "error")
				response.err = classifiedNativeError(message, detail, fmt.Errorf("Pi %s: %s", cmd, detail))
			}
			select {
			case ch <- response:
			default:
			}
		} else if !success {
			_ = p.publish("error", "Pi reported an uncorrelated failed RPC response.", nil)
		}
	case "turn_end", "agent_end":
		p.recordTurnError(message)
		if final := objectValue(message, "message"); final != nil {
			p.recordTurnError(final)
		}
		if messages, ok := message["messages"].([]any); ok {
			// A retry can include both the failed attempt and the recovered
			// reply. Earlier attempts must not undo the final message_end.
			for i := len(messages) - 1; i >= 0; i-- {
				if m, ok := messages[i].(map[string]any); ok && (stringValue(m, "role") == "assistant" || stringValue(m, "role") == "") {
					p.recordTurnError(m)
					break
				}
			}
		}
		if stringValue(message, "type") == "agent_end" && !boolValue(message, "willRetry") {
			p.mu.Lock()
			done, err := p.turnDone, p.runErr
			if _, flagged := message["willRetry"].(bool); flagged {
				// Modern runs may still compact, continue or abort after agent_end.
				done = p.legacyEnd
			}
			p.mu.Unlock()
			if done != nil {
				select {
				case done <- err:
				default:
				}
			}
		}
	case "message_update":
		p.recordTurnError(objectValue(message, "message"))
		p.recordTurnError(objectValue(message, "assistantMessageEvent"))
		event := objectValue(message, "assistantMessageEvent")
		if stringValue(event, "type") == "text_delta" {
			_ = p.publish("assistant_delta", stringValue(event, "delta"), nil)
		}
	case "message_end":
		final := objectValue(message, "message")
		if stringValue(final, "role") == "assistant" {
			// A tool-only or interrupted response may still have measured usage.
			// turn_end and agent_end echo these same messages.
			if data := piTokenUsage(final); data != nil {
				_ = p.publish("token_usage", "", data)
			}
			if stringValue(final, "stopReason") == "error" || stringValue(final, "stopReason") == "aborted" || stringValue(final, "errorMessage") != "" {
				p.recordTurnError(final)
			} else {
				p.mu.Lock()
				p.runErr = nil
				p.mu.Unlock()
				text := piText(final["content"])
				if text != "" {
					_ = p.publish("assistant_message", text, piForkPoint(final, text))
				}
			}
		}
	case "tool_execution_start":
		_ = p.publish("tool_call", stringValue(message, "toolName"), message)
	case "tool_execution_end":
		_ = p.publish("tool_result", stringValue(message, "toolName"), message)
	case "auto_retry_end":
		if !boolValue(message, "success") {
			p.mu.Lock()
			p.runErr = fmt.Errorf("Pi: %s", stringValue(message, "finalError"))
			p.mu.Unlock()
		}
	case "agent_settled":
		p.mu.Lock()
		done, err := p.turnDone, p.runErr
		p.mu.Unlock()
		if boolValue(message, "aborted") {
			err = context.Canceled
		}
		if done != nil {
			select {
			case done <- err:
			default:
			}
		}
	case "extension_error":
		_ = p.publish("error", stringValue(message, "error"), nil)
	case "extension_ui_request":
		method := stringValue(message, "method")
		if method == "select" || method == "confirm" || method == "input" || method == "editor" {
			p.mu.Lock()
			w := p.wire
			p.mu.Unlock()
			if w != nil {
				_ = w.Send(map[string]any{"type": "extension_ui_response", "id": message["id"], "cancelled": true})
			}
			_ = p.publish("notice", "Pi extension requested unsupported interactive UI ("+method+"); the dialog was cancelled without granting permission.", nil)
		} else if method == "notify" {
			_ = p.publish("notice", stringValue(message, "message"), nil)
		}
	}
}

func piText(content any) string {
	if text, ok := content.(string); ok {
		return text
	}
	values, _ := content.([]any)
	text := ""
	for _, raw := range values {
		value, _ := raw.(map[string]any)
		if stringValue(value, "type") == "text" {
			text += stringValue(value, "text")
		}
	}
	return text
}

func (p *Pi) recordTurnError(message map[string]any) {
	if role := stringValue(message, "role"); role != "" && role != "assistant" {
		return
	}
	if stringValue(message, "stopReason") == "aborted" || boolValue(message, "aborted") {
		p.mu.Lock()
		p.runErr = context.Canceled
		p.mu.Unlock()
		return
	}
	detail := stringValue(message, "errorMessage")
	if detail == "" && stringValue(message, "stopReason") == "error" {
		detail = "provider failed"
	}
	if detail != "" {
		cause := fmt.Errorf("Pi: %s", detail)
		err := classifiedNativeError(message, detail, cause)
		if modelUnavailable(err) && (piText(message["content"]) != "" || len(arrayValue(message, "content")) > 0) {
			err = cause
		}
		p.mu.Lock()
		// message_end, turn_end and agent_end can echo one failed message.
		repeated := p.runErr != nil && p.runErr.Error() == err.Error() && !modelUnavailable(p.runErr)
		p.runErr = err
		p.mu.Unlock()
		if !repeated && !modelUnavailable(err) {
			_ = p.publish("error", detail, nil)
		}
	}
}
