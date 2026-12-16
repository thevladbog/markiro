package main

import (
	"archive/tar"
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func archive(t *testing.T, extra string, typ byte) (*bytes.Buffer, string) {
	t.Helper()
	buf := new(bytes.Buffer)
	w := tar.NewWriter(buf)
	for _, file := range required {
		if err := w.WriteHeader(&tar.Header{Name: file, Size: 1, Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte("X")); err != nil {
			t.Fatal(err)
		}
	}
	if extra != "" {
		if err := w.WriteHeader(&tar.Header{Name: extra, Typeflag: typ}); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return buf, fmt.Sprintf("%x", sha256.Sum256(buf.Bytes()))
}
func TestPublish(t *testing.T) {
	dir := t.TempDir()
	a := strings.Repeat("a", 40) + "-1"
	b := strings.Repeat("b", 40) + "-2"
	check := func(want string) {
		t.Helper()
		got, err := current(dir)
		if err != nil || got != want {
			t.Fatalf("current %q expected %q: %v", got, want, err)
		}
		if want != "bundled" {
			data, err := os.ReadFile(filepath.Join(dir, "current", "landing-version.txt"))
			if err != nil || string(data) != want+"\n" {
				t.Fatal("wrong public marker", err)
			}
		}
	}
	check("bundled")
	publish := func(from, to string) error {
		buf, d := archive(t, "assets/nested/test.js", tar.TypeReg)
		return execute(dir, []string{"publish", from, to, d}, buf)
	}
	if err := publish("bundled", a); err != nil {
		t.Fatal(err)
	}
	check(a)
	for _, name := range []string{"../outside", "/absolute", ".env", "files/.env", "a/../secret", "index.html", "landing-version.txt", "a//b", "_astro/injected\\path", "images/symlink", "hardlink", "directory"} {
		typ := map[string]byte{"images/symlink": tar.TypeSymlink, "hardlink": tar.TypeLink, "directory": tar.TypeDir}[name]
		if typ == 0 {
			typ = tar.TypeReg
		}
		buf, d := archive(t, name, typ)
		if err := execute(dir, []string{"publish", a, b, d}, buf); err == nil {
			t.Fatal("accepted", name)
		}
		check(a)
	}
	buf, _ := archive(t, "", 0)
	if execute(dir, []string{"publish", a, b, strings.Repeat("0", 64)}, buf) == nil {
		t.Fatal("accepted wrong digest")
	}
	empty := make([]byte, 1024)
	if execute(dir, []string{"publish", a, b, fmt.Sprintf("%x", sha256.Sum256(empty))}, bytes.NewReader(empty)) == nil {
		t.Fatal("incomplete site")
	}
	if publish("bundled", b) == nil || publish(a, "../invalid") == nil || publish(a, a) == nil {
		t.Fatal("stale or invalid")
	}
	check(a)
	if err := publish(a, b); err != nil {
		t.Fatal(err)
	}
	check(b)
	if execute(dir, []string{"rollback", a}, nil) == nil {
		t.Fatal("stale rollback")
	}
	check(b)
	if err := execute(dir, []string{"rollback", b}, nil); err != nil {
		t.Fatal(err)
	}
	check(a)
	if err := execute(dir, []string{"rollback", a}, nil); err != nil {
		t.Fatal(err)
	}
	check("bundled")
	if execute(dir, []string{"rollback", "bundled"}, nil) == nil {
		t.Fatal("no prior release")
	}
}
