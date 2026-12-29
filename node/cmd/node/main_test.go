package main

import (
	"io"
	"os"
	"strings"
	"testing"
)

func TestAIBExecutableAndSubcommandModes(t *testing.T) {
	originalArgs, originalOut := os.Args, os.Stdout
	t.Cleanup(func() { os.Args, os.Stdout = originalArgs, originalOut })
	t.Setenv("FORKSELF_NODE_CONFIG", "")
	t.Setenv("FORKSELF_NODE_STATE", "")
	for _, tc := range []struct {
		args          []string
		versionPrefix string
	}{
		{[]string{"forkself", "--help"}, ""},
		{[]string{"forkself.exe", "--help"}, ""},
		{[]string{"forkself-node", "forkself", "--help"}, ""},
		{[]string{"fs", "--help"}, ""},
		{[]string{"fs.exe", "--help"}, ""},
		{[]string{"forkself-node", "fs", "--help"}, ""},
		{[]string{"forkself", "--version"}, "forkself "},
		{[]string{"forkself-node", "forkself", "--version"}, "forkself "},
		{[]string{"fs", "--version"}, "forkself "},
		{[]string{"forkself-node", "fs", "-v"}, "forkself "},
		{[]string{"forkself-node", "--version"}, "forkself-node "},
		{[]string{"forkself-node.update.tmp", "--version"}, "forkself-node "},
	} {
		args := tc.args
		read, write, err := os.Pipe()
		if err != nil {
			t.Fatal(err)
		}
		type output struct {
			raw []byte
			err error
		}
		done := make(chan output, 1)
		go func() {
			raw, err := io.ReadAll(read)
			done <- output{raw, err}
		}()
		os.Args, os.Stdout = args, write
		err = run()
		write.Close()
		out := <-done
		read.Close()
		os.Stdout = originalOut
		if err != nil || out.err != nil {
			t.Fatal(args, err, out.err)
		}
		if tc.versionPrefix != "" {
			if !strings.HasPrefix(string(out.raw), tc.versionPrefix+buildVersion+" ") {
				t.Fatal(args, string(out.raw))
			}
			continue
		}
		if !strings.Contains(string(out.raw), "forkself session send") || !strings.Contains(string(out.raw), "forkself workspace") {
			t.Fatal(args, err, out.err, string(out.raw))
		}
	}
	for _, legacy := range [][]string{
		{"aib", "--help"},
		{"forkself-node", "aib", "--help"},
	} {
		os.Args = legacy
		if err := run(); err == nil || !strings.Contains(err.Error(), "FORKSELF_NODE_CONFIG") {
			t.Fatalf("expected legacy CLI alias %v to be rejected, got %v", legacy, err)
		}
	}
}
