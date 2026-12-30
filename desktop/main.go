package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"hash/crc32"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

//go:embed agron-local.html
var page []byte

type entry struct {
	Name      string   `json:"name"`
	Size      int64    `json:"size"`
	Modified  int64    `json:"lastModified"`
	Slot      int      `json:"slot"`
	Auto      bool     `json:"managed,omitempty"`
	Skip      []string `json:"skip,omitempty"`
	Packed    bool     `json:"packed,omitempty"`
	Batch     bool     `json:"nativeBatch,omitempty"`
	Join      bool     `json:"nativeJoin,omitempty"`
	Lists     bool     `json:"nativeLists,omitempty"`
	Native    bool     `json:"nativeDigits,omitempty"`
	Quick     *entry   `json:"quick,omitempty"`
	quickName string
	scope     [32]byte
	offset    int64
	info      os.FileInfo
	folder    string
}
type local struct {
	root       string
	base       string
	host       string
	mu         sync.RWMutex
	files      []entry
	packMu     sync.Mutex
	numbers    map[int]*numericTable
	numericRAM int64
	listRAM    int64
	pairs      map[int]*pairIndex
	pairBytes  int
	settingsMu sync.Mutex
}

func (l *local) register(i os.FileInfo, skip []string, folder string) entry {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, old := range l.files {
		if old.folder == folder && old.Name == i.Name() && old.Size == i.Size() && old.info.ModTime() == i.ModTime() {
			return old
		}
	}
	d := entry{Name: i.Name(), Size: i.Size(), Modified: i.ModTime().UnixMilli(), Slot: len(l.files), info: i, folder: folder, Skip: skip, Auto: strings.HasPrefix(i.Name(), "agron-auto-") && strings.HasSuffix(i.Name(), ".agidx")}
	l.files = append(l.files, d)
	return d
}
func supported(n string) bool {
	switch strings.ToLower(filepath.Ext(n)) {
	case ".db", ".db3", ".sqlite", ".sqlite3", ".csv", ".tsv", ".txt", ".xlsx", ".xls", ".vcf", ".vcard", ".json", ".zip", ".agidx":
		return true
	}
	return false
}

// Only a real directory directly beside the executable may hold managed files.
func (l *local) indexFolder() (string, error) {
	dir := filepath.Join(l.root, "Indexes")
	info, err := os.Lstat(dir)
	if os.IsNotExist(err) {
		if err = os.Mkdir(dir, 0700); err != nil && !os.IsExist(err) {
			return "", err
		}
		info, err = os.Lstat(dir)
	}
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("unavailable index directory")
	}
	return dir, nil
}
func (l *local) directorySources() ([]entry, error) {
	rows, err := os.ReadDir(l.root)
	if err != nil {
		return nil, err
	}
	var sources []entry
	files := map[string]int64{}
	var candidates []os.FileInfo
	for _, row := range rows {
		if row.IsDir() || row.Type()&os.ModeSymlink != 0 || strings.HasPrefix(row.Name(), ".") || strings.HasPrefix(row.Name(), "~$") {
			continue
		}
		i, err := row.Info()
		if err != nil || !i.Mode().IsRegular() || i.Size() == 0 {
			continue
		}
		n := i.Name()
		if !supported(n) {
			if i.Size() < 100 || strings.EqualFold(filepath.Ext(n), ".exe") || strings.HasSuffix(strings.ToLower(n), ".html") {
				continue
			}
			f, e := os.Open(filepath.Join(l.root, n))
			if e != nil {
				continue
			}
			var b [16]byte
			_, e = io.ReadFull(f, b[:])
			f.Close()
			if e != nil || string(b[:]) != "SQLite format 3\x00" {
				continue
			}
		}
		files[strings.ToLower(n)] = i.Size()
		candidates = append(candidates, i)
	}
	for _, i := range candidates {
		var skip []string
		if strings.EqualFold(filepath.Ext(i.Name()), ".zip") {
			z, err := zip.OpenReader(filepath.Join(l.root, i.Name()))
			if err == nil {
				use := false
				for _, x := range z.File {
					if x.FileInfo().IsDir() {
						continue
					}
					name := strings.ToLower(filepath.Base(strings.ReplaceAll(x.Name, "\\", "/")))
					if n, ok := files[name]; ok && uint64(n) == x.UncompressedSize64 {
						skip = append(skip, name)
						continue
					}
					if !strings.HasSuffix(name, ".agidx") && !strings.HasSuffix(name, ".exe") && !strings.HasSuffix(name, ".html") {
						use = true
					}
				}
				z.Close()
				if !use {
					continue
				}
			}
		}
		item := l.register(i, skip, l.root)
		if !strings.EqualFold(filepath.Ext(item.Name), ".agidx") {
			sources = append(sources, item)
		}
	}
	return sources, nil
}

func (l *local) discover() error {
	if _, err := l.directorySources(); err != nil {
		return err
	}
	// Keep reading legacy companions in the root, without moving user files.
	if dir, err := l.indexFolder(); err == nil {
		l.loadPack(dir)
		indexes, _ := os.ReadDir(dir)
		for _, row := range indexes {
			if !strings.EqualFold(filepath.Ext(row.Name()), ".agidx") || row.Type()&os.ModeSymlink != 0 {
				continue
			}
			if info, err := row.Info(); err == nil && info.Mode().IsRegular() && info.Size() > 0 {
				l.register(info, nil, dir)
			}
		}
	}
	return nil
}
func (l *local) bySlot(s string) (entry, bool) {
	i, e := strconv.Atoi(s)
	l.mu.RLock()
	defer l.mu.RUnlock()
	if e != nil || i < 0 || i >= len(l.files) {
		return entry{}, false
	}
	return l.files[i], true
}

var diskReads = make(chan struct{}, 4)

func (l *local) read(w http.ResponseWriter, r *http.Request) {
	d, ok := l.bySlot(r.URL.Query().Get("i"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	p := filepath.Join(d.folder, d.Name)
	if d.Packed {
		p = filepath.Join(d.folder, packName)
	}
	f, err := os.Open(p)
	if err != nil {
		http.Error(w, "missing", 410)
		return
	}
	defer f.Close()
	now, err := f.Stat()
	if err != nil || !os.SameFile(d.info, now) || now.Size() < d.offset+d.Size || !d.Packed && (d.Size != now.Size() || !d.info.ModTime().Equal(now.ModTime())) {
		http.Error(w, "changed", 409)
		return
	}
	ranges := strings.Split(r.URL.Query().Get("r"), ",")
	if len(ranges) > 128 {
		http.Error(w, "ranges", 400)
		return
	}
	var sections []*io.SectionReader
	var total int64
	for _, v := range ranges {
		a, b, _ := strings.Cut(v, "-")
		pos, e1 := strconv.ParseInt(a, 10, 64)
		size, e2 := strconv.ParseInt(b, 10, 64)
		if e1 != nil || e2 != nil || pos < 0 || size < 0 || size > d.Size || pos > d.Size-size || total > 1<<62-size {
			http.Error(w, "range", 416)
			return
		}
		sections = append(sections, io.NewSectionReader(f, d.offset+pos, size))
		total += size
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(total, 10))
	// Scattered SQLite leaf pages can be many seeks apart. Fetch small
	// batches concurrently, preserving the exact requested byte order.
	if !d.Packed && len(sections) >= 3 && total <= 2<<20 {
		data := make([]byte, total)
		var wg sync.WaitGroup
		var failed atomic.Bool
		var pos int64
		for _, section := range sections {
			select {
			case diskReads <- struct{}{}:
			case <-r.Context().Done():
				wg.Wait()
				return
			}
			dest := data[pos : pos+section.Size()]
			pos += section.Size()
			wg.Add(1)
			go func() {
				defer wg.Done()
				defer func() { <-diskReads }()
				if _, err := io.ReadFull(section, dest); err != nil {
					failed.Store(true)
				}
			}()
		}
		wg.Wait()
		if failed.Load() {
			w.Header().Del("Content-Length")
			http.Error(w, "read failed", http.StatusInternalServerError)
			return
		}
		w.Write(data)
		return
	}
	for _, section := range sections {
		if _, err := io.Copy(w, section); err != nil {
			return
		}
	}
}
func (l *local) save(r *http.Request) (entry, error) {
	bad := errors.New("invalid index")
	src, ok := l.bySlot(r.URL.Query().Get("i"))
	if !ok || (!src.Packed && strings.EqualFold(filepath.Ext(src.Name), ".agidx")) || r.ContentLength < 24 || r.Header.Get("X-Index") != "agron-v10" {
		return entry{}, bad
	}
	dir, err := l.indexFolder()
	if err != nil {
		return entry{}, err
	}
	tmp, err := os.CreateTemp(dir, ".agron-*.part")
	if err != nil {
		return entry{}, err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	h := sha256.New()
	size, err := io.Copy(io.MultiWriter(tmp, h), r.Body)
	if err != nil || size != r.ContentLength {
		return entry{}, bad
	}
	var head [8]byte
	var tail [16]byte
	if _, err = tmp.ReadAt(head[:], 0); err != nil || string(head[:]) != "AGLOCAL8" {
		return entry{}, bad
	}
	if _, err = tmp.ReadAt(tail[:], size-16); err != nil || !bytes.Equal(head[:], tail[8:]) {
		return entry{}, bad
	}
	n := int64(binary.LittleEndian.Uint32(tail[:4]))
	if n < 1 || n > 128<<20 || n > size-24 {
		return entry{}, bad
	}
	doc := make([]byte, n)
	if _, err = tmp.ReadAt(doc, size-16-n); err != nil || crc32.ChecksumIEEE(doc) != binary.LittleEndian.Uint32(tail[4:8]) {
		return entry{}, bad
	}
	var m struct {
		Version    int
		Origin     string
		SourceSize int64
		Kind       string
		Identity   string
		Total      int64
	}
	if json.Unmarshal(doc, &m) != nil || len(m.Identity) != 64 || m.Total < 0 {
		return entry{}, bad
	}
	key := r.Header.Get("X-Index-Scope")
	if src.Packed {
		if !src.Auto || m.Kind != "" || m.Version != 5 || m.Origin != src.Name || m.SourceSize != src.Size || size >= src.Size {
			return entry{}, bad
		}
		key = hex.EncodeToString(src.scope[:])
	} else if m.Origin != "" || m.Version != 2 && (m.Kind != "" || m.Version < 3 || m.Version > 4) {
		return entry{}, bad
	}
	return l.appendIndex(dir, tmp, m.Kind, m.Identity, key, h.Sum(nil), size, m.Origin)
}
func (l *local) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Frame-Options", "DENY")
	if r.Host != l.host || !strings.HasPrefix(r.URL.Path, l.base) || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		http.NotFound(w, r)
		return
	}
	if origin := r.Header.Get("Origin"); origin != "" && origin != "http://"+l.host {
		http.Error(w, "origin", 403)
		return
	}
	if r.Method == "POST" && r.Header.Get("Origin") != "http://"+l.host {
		http.Error(w, "origin", 403)
		return
	}
	path := r.URL.Path[len(l.base):]
	switch r.Method + " " + path {
	case "GET ":
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(page)
	case "GET update", "POST update":
		l.update(w, r)
	case "GET settings", "POST settings":
		l.settings(w, r)
	case "GET files":
		w.Header().Set("Content-Type", "application/json")
		l.mu.RLock()
		data := append([]entry{}, l.files...)
		l.mu.RUnlock()
		json.NewEncoder(w).Encode(data)
	case "POST batch":
		l.batch(w, r)
	case "POST lists":
		l.selectedLists(w, r)
	case "POST digits":
		l.searchNumbers(w, r)
	case "GET read":
		l.read(w, r)
	case "POST sources":
		if r.Header.Get("X-Index") != "agron-v10" {
			http.Error(w, "invalid request", 403)
			return
		}
		sources, err := l.directorySources()
		if err != nil {
			http.Error(w, "directory unavailable", 409)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(sources)
	case "POST retire":
		if r.Header.Get("X-Index") != "agron-v10" || !l.retire(r.URL.Query().Get("i")) {
			http.Error(w, "index retained", 409)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	case "POST quick":
		d, e := l.saveQuick(r)
		if e != nil {
			http.Error(w, "accelerator not saved", 507)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(d)
	case "POST save":
		d, e := l.save(r)
		if e != nil {
			http.Error(w, "index not saved", 507)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(d)
	default:
		http.NotFound(w, r)
	}
}
func run() error {
	p, err := os.Executable()
	if err != nil {
		return err
	}
	l := &local{root: filepath.Dir(p)}
	if err = l.discover(); err != nil {
		return err
	}
	l.openNumbers()
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer ln.Close()
	l.host = ln.Addr().String()
	key := make([]byte, 24)
	if _, err = rand.Read(key); err != nil {
		return err
	}
	l.base = "/" + hex.EncodeToString(key) + "/"
	page = bytes.Replace(page, []byte("connect-src 'none'"), []byte("connect-src 'self'"), 1)
	page = bytes.Replace(page, []byte("<html lang="), []byte("<html data-portable=\"1\" lang="), 1)
	address := "http://" + l.host + l.base
	server := &http.Server{Handler: l, ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 100 * time.Second}
	go func() { _ = server.Serve(ln) }()
	defer server.Close()
	err = launch(address)
	// Let any index file already being committed finish before releasing the drive.
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = server.Shutdown(ctx)
	return err
}
func main() {
	if e := run(); e != nil {
		showError(e)
	}
}
