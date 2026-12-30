package main

import (
	"bytes"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func prefRequest(l *local, method, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://"+l.host+l.base+"settings", strings.NewReader(body))
	r.Header.Set("Origin", "http://"+l.host)
	r.Header.Set("X-Index", "agron-v10")
	w := httptest.NewRecorder()
	l.ServeHTTP(w, r)
	return w
}
func TestViewAcrossRestarts(t *testing.T) {
	l := example(t)
	if w := prefRequest(l, "GET", ""); w.Code != 204 {
		t.Fatalf("initial response %d", w.Code)
	}
	valid := `{"version":1,"mode":"sheet","size":19,"dark":true,"columns":{"field:phone":false},"widths":{"field:person":327},"sources":["a","d"],"sort":{"key":"field:number","desc":true},"remember":true,"records":{"signature":{"stars":[4],"map":{"city":2}}}}`
	if w := prefRequest(l, "POST", valid); w.Code != 204 {
		t.Fatalf("save failed %v", w.Code)
	}
	next := &local{root: l.root, base: "/different/", host: "127.0.0.1:24680"}
	if e := next.discover(); e != nil || len(next.files) != 1 {
		t.Fatal("settings mistaken for data", e)
	}
	before := prefRequest(next, "GET", "")
	if before.Code != 200 || !strings.Contains(before.Body.String(), `"field:person":327`) || !strings.Contains(before.Body.String(), `"stars":[4]`) {
		t.Fatal(before.Body.String())
	}
	for _, body := range []string{valid + "{}", valid[:len(valid)-1] + `,"search":"do not store"}`, strings.Replace(valid, "327", "900", 1), strings.Replace(valid, "19", "48", 1)} {
		if w := prefRequest(next, "POST", body); w.Code != 400 {
			t.Errorf("expected rejection, got %d", w.Code)
		}
	}
	if !bytes.Equal(before.Body.Bytes(), prefRequest(next, "GET", "").Body.Bytes()) {
		t.Fatal("failed save replaced the previous settings")
	}
	off := strings.Replace(valid, `"remember":true`, `"remember":false`, 1)
	if w := prefRequest(next, "POST", off); w.Code != 204 {
		t.Fatalf("replace failed %d", w.Code)
	}
	data, e := os.ReadFile(filepath.Join(l.root, "Indexes", settingsFile))
	if e != nil || bytes.Contains(data, []byte("stars")) || !bytes.Contains(data, []byte("327")) {
		t.Fatal("unexpected preferences after opt-out", e)
	}
}
func TestSettingsMustUseLocalOrigin(t *testing.T) {
	l := example(t)
	for _, origin := range []string{"", "http://example.org", "http://" + l.host} {
		r := httptest.NewRequest("POST", "http://"+l.host+l.base+"settings", strings.NewReader("{}"))
		r.Header.Set("Origin", origin)
		if origin != "http://"+l.host {
			r.Header.Set("X-Index", "agron-v10")
		}
		w := httptest.NewRecorder()
		l.ServeHTTP(w, r)
		if w.Code != 403 {
			t.Errorf("expected unauthorized origin or missing application header to be rejected, got %d", w.Code)
		}
	}
}
