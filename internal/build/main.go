// Command build creates and removes project binaries without shell-specific commands.
package main

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

func main() {
	var (
		outputDir string
		goos      string
		goarch    string
		ldflags   string
		clean     bool
	)
	flag.StringVar(&outputDir, "out", "bin", "directory for built binaries")
	flag.StringVar(&goos, "goos", "", "target GOOS")
	flag.StringVar(&goarch, "goarch", "", "target GOARCH")
	flag.StringVar(&ldflags, "ldflags", "", "arguments passed to go build -ldflags")
	flag.BoolVar(&clean, "clean", false, "remove the output directory")
	flag.Parse()

	if clean {
		if err := os.RemoveAll(outputDir); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}

	packages := flag.Args()
	if len(packages) == 0 {
		fmt.Fprintln(os.Stderr, "provide at least one package after --")
		os.Exit(2)
	}
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	for _, pkg := range packages {
		if err := build(outputDir, pkg, goos, goarch, ldflags); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	}
}

func build(outputDir, pkg, goos, goarch, ldflags string) error {
	args := []string{"build"}
	if ldflags != "" {
		args = append(args, "-ldflags", ldflags)
	}
	args = append(args, "-o", binaryPath(outputDir, pkg, goos, goarch), pkg)

	cmd := exec.Command("go", args...)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.Env = os.Environ()
	if goos != "" {
		cmd.Env = append(cmd.Env, "GOOS="+goos)
	}
	if goarch != "" {
		cmd.Env = append(cmd.Env, "GOARCH="+goarch)
	}
	return cmd.Run()
}

func binaryPath(outputDir, pkg, goos, goarch string) string {
	name := filepath.Base(pkg)
	if goos != "" && goarch != "" {
		name += "-" + goos + "-" + goarch
	}
	if goos == "windows" || (goos == "" && runtime.GOOS == "windows") {
		name += ".exe"
	}
	return filepath.Join(outputDir, strings.TrimSuffix(name, ".exe")+executableSuffix(goos))
}

func executableSuffix(goos string) string {
	if goos == "windows" || (goos == "" && runtime.GOOS == "windows") {
		return ".exe"
	}
	return ""
}
