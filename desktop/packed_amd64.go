package main

//go:noescape
func matchBCD(data *byte, rows int, pattern *[16]byte, length int, out *byte)
