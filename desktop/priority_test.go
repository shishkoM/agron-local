package main

import (
	"context"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestBatchCanReadOneFieldBeforeEverythingElse(t *testing.T) {
	// Leave both ready channels open. Four overlapping reads must neither
	// wait for an unrelated column nor instantiate the field more than once.
	keys := &wordData{count: 2}
	if !keys.parse([]byte(`["א","ב"]`), 2) {
		t.Fatal("keys")
	}
	var calls atomic.Int32
	loader := sync.OnceValues(func() (wordField, bool) {
		calls.Add(1)
		return wordField{keys: keys, codes: []byte{0, 1, 0, 1}, stride: 1}, true
	})
	s := &numericSegment{n: 4, done: make(chan struct{}), listReady: make(chan struct{}),
		fields: map[int]readField{3: loader}}
	table := &numericTable{catalog: &wordCatalog{}, byStart: map[int]*numericSegment{0: s}}
	l := local{numbers: map[int]*numericTable{1: table}}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			body := strings.NewReader(`{"count":1,"terms":[{"text":"א","groups":[3]}]}`)
			r := httptest.NewRequest("POST", "/batch?i=1", body).WithContext(ctx)
			r.Header.Set("X-Index", "agron-v10")
			w := httptest.NewRecorder()
			l.batch(w, r)
			if w.Code != 200 || w.Body.Len() != 4 || w.Body.Bytes()[0] != 5 {
				t.Errorf("incomplete first response (%d)", w.Code)
			}
		}()
	}
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatal("duplicate column load")
	}
}
