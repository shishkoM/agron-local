package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
)

// One file per portable folder. The allowlist deliberately has no search
// fields, query history, row contents, filter values or scroll positions.
const settingsFile = "Agron.settings"
const settingsLimit = 16 << 20

type sourcePrefs struct {
	Stars []int64        `json:"stars"`
	Map   map[string]int `json:"map"`
}
type savedSort struct {
	Key  string `json:"key"`
	Desc bool   `json:"desc"`
}
type viewPrefs struct {
	Version       int                    `json:"version"`
	RelationsTable bool                   `json:"relationsTable"`
	Size          int                    `json:"size"`
	Dark     bool                   `json:"dark"`
	Black    bool                   `json:"black"`
	Mode     string                 `json:"mode"`
	Expanded bool                   `json:"expanded"`
	Widths      map[string]int         `json:"widths"`
	Columns     map[string]bool        `json:"columns"`
	ColumnOrder []string               `json:"columnOrder"`
	Sources  []string               `json:"sources"`
	Sort     *savedSort             `json:"sort"`
	Remember bool                   `json:"remember"`
	Records  map[string]sourcePrefs `json:"records,omitempty"`
}

func decodeSettings(r io.Reader) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(r, settingsLimit+1))
	if err != nil || len(raw) > settingsLimit {
		return nil, errors.New("invalid settings size")
	}
	var p viewPrefs
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(&p) != nil || d.Decode(new(any)) != io.EOF || p.Version != 1 || p.Size < 10 || p.Size > 32 ||
		(p.Mode != "sheet" && p.Mode != "list" && p.Mode != "grid") {
		return nil, errors.New("invalid settings")
	}
	for _, w := range p.Widths {
		if w < 78 || w > 800 {
			return nil, errors.New("invalid column width")
		}
	}
	if !p.Remember {
		p.Records = nil
	}
	return json.Marshal(p)
}

func writeSettings(dir, path string, data []byte) error {
	f, e := os.CreateTemp(dir, ".view-*.part")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	_, e = f.Write(data)
	if e == nil {
		e = f.Sync()
	}
	cerr := f.Close()
	if e != nil {
		return e
	}
	if cerr != nil {
		return cerr
	}
	return replaceSettingsFile(f.Name(), path)
}
func (l *local) settings(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Index") != "agron-v10" {
		http.Error(w, "invalid request", 403)
		return
	}
	l.settingsMu.Lock()
	defer l.settingsMu.Unlock()
	dir, e := l.indexFolder()
	if e != nil {
		http.Error(w, "settings unavailable", 503)
		return
	}
	path := filepath.Join(dir, settingsFile)
	info, e := os.Lstat(path)
	if e != nil && !os.IsNotExist(e) || e == nil && !info.Mode().IsRegular() {
		http.Error(w, "settings unavailable", 409)
		return
	}
	if r.Method == http.MethodGet {
		if os.IsNotExist(e) {
			w.WriteHeader(204)
			return
		}
		f, e := os.Open(path)
		if e != nil {
			http.Error(w, "settings unavailable", 409)
			return
		}
		defer f.Close()
		data, e := decodeSettings(f)
		if e != nil {
			http.Error(w, "invalid settings", 422)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write(data)
		return
	}
	data, e := decodeSettings(r.Body)
	if e != nil {
		http.Error(w, "invalid settings", 400)
		return
	}
	if err := writeSettings(dir, path, data); err != nil {
		http.Error(w, fmt.Sprintf("settings not saved: %v", err), http.StatusInsufficientStorage)
		return
	}
	w.WriteHeader(204)
}
