//go:build !windows

package main

import "os"

func replaceSettingsFile(tempPath, destinationPath string) error {
	return os.Rename(tempPath, destinationPath)
}
