//go:build windows

package main

import "golang.org/x/sys/windows"

// The temporary file is created beside the destination, so MoveFileExW
// performs an on-volume replacement and preserves the old file on failure.
func replaceSettingsFile(tempPath, destinationPath string) error {
	from, err := windows.UTF16PtrFromString(tempPath)
	if err != nil { return err }
	to, err := windows.UTF16PtrFromString(destinationPath)
	if err != nil { return err }
	return windows.MoveFileEx(from, to, windows.MOVEFILE_REPLACE_EXISTING|windows.MOVEFILE_WRITE_THROUGH)
}
