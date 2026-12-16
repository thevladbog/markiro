// markiro-landing runs only on docker exec, as the same unprivileged user as Caddy.
package main

import (
	"archive/tar"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

const store = "/config/markiro-landing"
const maxBytes = 160 << 20
const bundled = "bundled"

var (
	version  = regexp.MustCompile("^[0-9a-f]{40}-[1-9][0-9]{0,18}$")
	checksum = regexp.MustCompile("^[0-9a-f]{64}$")
	filename = regexp.MustCompile("^([A-Za-z0-9_-][A-Za-z0-9._-]*/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$")
	required = []string{"index.html", "404.html", "sitemap.xml", "instruktsii/index.html", "en/instructions/index.html", "legal/artifacts.json"}
	invalid  = errors.New("invalid or stale landing release")
)

func valid(dir, id string) bool {
	if id == bundled {
		return true
	}
	if !version.MatchString(id) {
		return false
	}
	b, err := os.ReadFile(filepath.Join(dir, id, "site", "landing-version.txt"))
	return err == nil && string(b) == id+"\n"
}
func current(dir string) (string, error) {
	dest, err := os.Readlink(filepath.Join(dir, "current"))
	if errors.Is(err, os.ErrNotExist) {
		return bundled, nil
	}
	id, ok := strings.CutSuffix(dest, "/site")
	if err != nil || !ok || !version.MatchString(id) || !valid(dir, id) {
		return "", invalid
	}
	return id, nil
}

// Nothing in the input can introduce a link, replace an existing file or
// choose a mode. The digest covers the entire stream, including tar padding.
func unpack(site string, input io.Reader, expected string) error {
	h := sha256.New()
	limited := &io.LimitedReader{R: input, N: maxBytes + 1}
	src := io.TeeReader(limited, h)
	r := tar.NewReader(src)
	for n := 0; ; n++ {
		f, err := r.Next()
		if err == io.EOF {
			break
		}
		if err != nil || n >= 5000 || f.Typeflag != tar.TypeReg || f.Format != tar.FormatUSTAR || !filename.MatchString(f.Name) || len(f.Name) > 240 || f.Name == "landing-version.txt" {
			return invalid
		}
		name := filepath.Join(site, f.Name)
		if err = os.MkdirAll(filepath.Dir(name), 0700); err != nil {
			return err
		}
		out, err := os.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, err = io.Copy(out, r)
		closeErr := out.Close()
		if err != nil || closeErr != nil {
			return invalid
		}
	}
	if _, err := io.Copy(io.Discard, src); err != nil || limited.N == 0 || fmt.Sprintf("%x", h.Sum(nil)) != expected {
		return invalid
	}
	for _, name := range required {
		info, err := os.Stat(filepath.Join(site, name))
		if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
			return invalid
		}
	}
	return nil
}

func switchTo(dir, id string) error {
	if !valid(dir, id) {
		return invalid
	}
	live := filepath.Join(dir, "current")
	if id == bundled {
		return os.Remove(live)
	}
	tmp, err := os.MkdirTemp(dir, ".switch-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	link := filepath.Join(tmp, "next")
	if err = os.Symlink(id+"/site", link); err != nil {
		return err
	}
	return os.Rename(link, live)
}

func execute(dir string, args []string, input io.Reader) error {
	lock, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return err
	}
	old, err := current(dir)
	if err != nil {
		return err
	}
	if len(args) == 1 && args[0] == "status" {
		fmt.Println(old)
		return nil
	}
	if len(args) < 2 || args[1] != old {
		return invalid
	}
	if len(args) == 2 && args[0] == "rollback" && old != bundled {
		prev, err := os.ReadFile(filepath.Join(dir, old, "previous"))
		if err != nil {
			return err
		}
		return switchTo(dir, string(prev))
	}
	if len(args) != 4 || args[0] != "publish" || !version.MatchString(args[2]) || !checksum.MatchString(args[3]) {
		return invalid
	}
	id := args[2]
	stage, err := os.MkdirTemp(dir, ".incoming-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	site := filepath.Join(stage, "site")
	if err = os.Mkdir(site, 0700); err != nil {
		return err
	}
	if err = unpack(site, input, args[3]); err != nil {
		return err
	}
	if err = os.WriteFile(filepath.Join(stage, "previous"), []byte(old), 0600); err != nil {
		return err
	}
	if err = os.WriteFile(filepath.Join(site, "landing-version.txt"), []byte(id+"\n"), 0600); err != nil {
		return err
	}
	if err = os.Rename(stage, filepath.Join(dir, id)); err != nil {
		return err
	}
	if err = switchTo(dir, id); err != nil {
		return err
	}
	// Keep the new site plus the last two versions, including the fallback
	// needed if this candidate fails its public checks. Ignore unrelated data.
	prev, _ := os.ReadFile(filepath.Join(dir, old, "previous"))
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() && name != id && name != old && name != string(prev) && version.MatchString(name) && valid(dir, name) {
			if os.RemoveAll(filepath.Join(dir, name)) != nil {
				fmt.Fprintln(os.Stderr, "landing retention failed")
			}
		}
	}
	return nil
}

func run(args []string) error {
	if err := os.MkdirAll(store, 0700); err != nil {
		return err
	}
	if len(args) > 0 && args[0] == "publish" {
		var fs syscall.Statfs_t
		if err := syscall.Statfs(store, &fs); err != nil {
			return err
		}
		if uint64(fs.Bavail)*uint64(fs.Bsize) < (8<<30)+2*maxBytes {
			return errors.New("insufficient free space")
		}
	}
	return execute(store, args, os.Stdin)
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "landing command failed")
		os.Exit(1)
	}
}
