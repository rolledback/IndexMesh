package config

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"sync"
)

var (
	ErrSave     = errors.New("cannot save configuration; check directory permissions and free space")
	ErrConflict = errors.New("settings changed; reload and try again")
)

type Store struct {
	mu    sync.RWMutex
	dir   string
	state State
}

// Call only after all listeners have bound. The state, including credentials and
// pending route ownership, is replaced in a single rename.
func Open(dir, web string, pairing Pairing) (*Store, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	absolute := func(p string) (string, error) {
		path, err := filepath.EvalSymlinks(p)
		if err != nil {
			return "", err
		}
		return filepath.Abs(path)
	}
	base, err := absolute(dir)
	if err != nil {
		return nil, err
	}
	static, err := absolute(web)
	if err != nil {
		return nil, fmt.Errorf("static directory: %w", err)
	}
	if rel, err := filepath.Rel(static, base); err == nil && filepath.IsLocal(rel) {
		return nil, errors.New("configuration must be outside the static directory")
	}
	files, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	store := &Store{dir: dir}
	settings := filepath.Join(dir, "settings.json")
	marker := filepath.Join(dir, ".initialized")
	state := State{pairing: pairing, Theme: defaultTheme}
	var legacy []byte
	if len(files) > 0 {
		if err := regular(marker); err != nil {
			return nil, err
		}
		data, err := read(settings)
		if err != nil {
			return nil, err
		}
		var fields map[string]json.RawMessage
		if json.Unmarshal(data, &fields) != nil {
			return nil, errors.New("malformed settings.json")
		}
		if _, ok := fields["version"]; ok {
			for _, key := range []string{"endpoint", "url", "base", "priority", "peers", "seed", "passwordHash", "setup", "prowlarrKey", "indexMeshKey", "local", "catalog", "bindings"} {
				if fields[key] == nil || string(fields[key]) == "null" {
					return nil, errors.New("incomplete v2 settings.json")
				}
			}
			if !decode(data, &state) {
				return nil, errors.New("malformed v2 settings.json")
			}
			if err := state.Validate(); err != nil {
				return nil, err
			}
		} else {
			legacy, err = read(filepath.Join(dir, "secrets.json"))
			if err != nil || !recognized(data, legacy) {
				return nil, errors.New("unrecognized configuration; restore valid files")
			}
		}
	}
	if err := os.Chmod(dir, 0700); err != nil {
		return nil, err
	}
	if state.Version == 2 {
		if err := os.Chmod(settings, 0600); err != nil {
			return nil, err
		}
		state.renew(State{})
		state.Revision = rand.Text()
		store.state = state
		return store, nil
	}
	if len(files) == 0 {
		f, err := os.OpenFile(marker, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return nil, err
		}
		if err := f.Close(); err != nil {
			return nil, err
		}
	}
	if err := store.Save(fresh(pairing)); err != nil {
		if len(files) == 0 {
			err = errors.Join(err, os.Remove(marker))
		}
		return nil, err
	}
	if legacy != nil {
		if err := os.Remove(filepath.Join(dir, "secrets.json")); err != nil {
			return nil, err
		}
	}
	return store, nil
}
func regular(path string) error {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return fmt.Errorf("missing or unreadable %s", filepath.Base(path))
	}
	return nil
}
func read(path string) ([]byte, error) {
	if err := regular(path); err != nil {
		return nil, err
	}
	return os.ReadFile(path)
}
func decode(data []byte, v any) bool {
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	return d.Decode(v) == nil && d.Decode(new(any)) == io.EOF
}
func recognized(data, secrets []byte) bool {
	var old struct {
		TunnelAddress, ProwlarrURL string
		WireguardPort, AppPort     int
		Reachable, SettingsOpened  bool
		Peers                      []json.RawMessage
		SourcePins                 map[int]string
	}
	var keys struct{ PrivateKey, IndexMeshKey, ProwlarrKey, ProwlarrFor string }
	if !decode(data, &old) || !decode(secrets, &keys) {
		return false
	}
	legacy, err := base64.StdEncoding.DecodeString(keys.PrivateKey)
	return err == nil && len(legacy) == 32 && old.Peers != nil && old.SourcePins != nil && old.TunnelAddress != "" && old.WireguardPort > 0 && old.AppPort > 0 && len(keys.IndexMeshKey) >= 26 && old.ProwlarrURL == keys.ProwlarrFor
}

// Published snapshots are immutable; callers clone mutable fields before edits.
func (s *Store) Get() State { s.mu.RLock(); defer s.mu.RUnlock(); return s.state }
func (s *Store) Save(next State) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if next.Revision != s.state.Revision {
		return ErrConflict
	}
	if reflect.DeepEqual(next, s.state) {
		return nil
	}
	if err := next.Validate(); err != nil {
		return err
	}
	f, err := os.CreateTemp(s.dir, ".save-*")
	if err != nil {
		return ErrSave
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(next)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err != nil || closeErr != nil || os.Rename(f.Name(), filepath.Join(s.dir, "settings.json")) != nil {
		return ErrSave
	}
	next.Revision = rand.Text()
	next.renew(s.state)
	s.state = next
	return nil
}
