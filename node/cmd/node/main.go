package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/yttydcs/forkself/node/internal/platform"
)

var (
	buildVersion = "dev"
	buildChannel = "dev"
	buildCommit  = ""
	buildTime    = ""
)

func main() {
	if err := run(); err != nil {
		slog.Error("node stopped", "error", err)
		os.Exit(1)
	}
}

func isCLIName(name string) bool {
	return name == "forkself" || name == "fs" || name == "aib"
}

func run() error {
	name := strings.TrimSuffix(strings.ToLower(filepath.Base(os.Args[0])), ".exe")
	args := os.Args[1:]
	cli := isCLIName(name)
	if !cli && len(args) > 0 && isCLIName(args[0]) {
		cli = true
		args = args[1:]
	}
	if len(args) > 0 && (args[0] == "--version" || args[0] == "-v") {
		product := "forkself-node"
		if cli {
			product = "forkself"
		}
		fmt.Printf("%s %s (channel=%s commit=%s built=%s)\n", product, buildVersion, buildChannel, buildCommit, buildTime)
		return nil
	}
	if cli {
		return platform.RunAIB(context.Background(), args, os.Stdin, os.Stdout)
	}
	configPath := platform.ConfigEnv("FORKSELF_NODE_CONFIG")
	statePath := platform.ConfigEnv("FORKSELF_NODE_STATE")
	if len(args) > 0 && args[0] == "plugin" {
		return platform.RunHarnessPlugin(args[1:], configPath, statePath, os.Stdout)
	}
	if configPath == "" || statePath == "" {
		return fmt.Errorf("set FORKSELF_NODE_CONFIG and FORKSELF_NODE_STATE to separate local JSON configuration/private state paths")
	}
	platform.BuildVersion, platform.BuildChannel = buildVersion, buildChannel
	platform.BuildCommit, platform.BuildTime = buildCommit, buildTime
	node, err := platform.NewServiceRuntime(configPath, statePath)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return node.Run(ctx)
}
