package main

import (
	"fmt"
	"os"
	"os/signal"
	"syscall"
)

func launch(address string) error {
	ch := make(chan os.Signal, 1)
	signal.Notify(ch, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(ch)
	fmt.Println(address)
	<-ch
	return nil
}
func showError(e error) { fmt.Fprintln(os.Stderr, e) }

func lockPack(f *os.File) error {
	return syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
}
