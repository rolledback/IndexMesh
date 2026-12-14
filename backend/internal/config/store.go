package config

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
)

var (
	ErrSave     = errors.New("cannot save configuration; check the configuration directory, permissions and free space")
	ErrConflict = errors.New("settings changed; reload and try again")
)

type Store struct {
	mu    sync.RWMutex
	dir   string
	state State
}

func Open(dir, staticDir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	absolute := func(path string) (string, error) {
		real, err := filepath.EvalSymlinks(path)
		if err != nil {
			return "", err
		}
		return filepath.Abs(real)
	}
	realDir, err := absolute(dir)
	if err != nil {
		return nil, err
	}
	web, err := absolute(staticDir)
	if err != nil {
		return nil, fmt.Errorf("static directory: %w", err)
	}
	if rel, err := filepath.Rel(web, realDir); err == nil && (rel == "." || filepath.IsLocal(rel)) {
		return nil, errors.New("configuration must be outside the static directory")
	}
	files, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var state State
	if len(files) != 0 {
		if err := read(filepath.Join(dir, "settings.json"), &state); err != nil {
			return nil, err
		}
		if err := read(filepath.Join(dir, "secrets.json"), &state.Secrets); err != nil {
			return nil, err
		}
		if err := state.validate(); err != nil {
			return nil, err
		}
	}
	if err := os.Chmod(dir, 0700); err != nil {
		return nil, err
	}
	return &Store{dir: dir, state: state}, nil
}

// Prepare a candidate without committing a port or address that might fail to bind.
func (s *Store) Startup(port, appPort int, address string) (State, error) {
	state := s.state
	if state.PrivateKey == "" {
		state = fresh()
	}
	if port != 0 {
		state.WireGuardPort = port
	}
	if appPort != 0 {
		state.AppPort = appPort
	}
	if address != "" {
		state.TunnelAddress = address
	}
	err := state.validate()
	return state, err
}

func (s *Store) SaveStartup(state State) error {
	// Distinguish an empty first install from the loss of both JSON files.
	flags := os.O_WRONLY | os.O_CREATE
	if s.state.PrivateKey == "" {
		flags |= os.O_EXCL
	}
	marker, err := os.OpenFile(filepath.Join(s.dir, ".initialized"), flags, 0600)
	if err != nil {
		return err
	}
	if err := marker.Close(); err != nil {
		return err
	}
	return s.save(state)
}

func read(path string, dest any) error {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return fmt.Errorf("missing or unreadable %s; restore both configuration files", filepath.Base(path))
	}
	if err := os.Chmod(path, 0600); err != nil {
		return err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if d.Decode(dest) != nil || d.Decode(new(any)) != io.EOF {
		return fmt.Errorf("malformed %s; restore a valid configuration", filepath.Base(path))
	}
	return nil
}

func (s *Store) replace(name string, v any) error {
	f, err := os.CreateTemp(s.dir, ".save-*")
	if err != nil {
		return ErrSave
	}
	defer os.Remove(f.Name())
	encodeErr := json.NewEncoder(f).Encode(v)
	syncErr := f.Sync()
	if err := f.Close(); err != nil || encodeErr != nil || syncErr != nil {
		return ErrSave
	}
	if err := os.Rename(f.Name(), filepath.Join(s.dir, name)); err != nil {
		return ErrSave
	}
	return nil
}

// Writers replace whole snapshots. Readers can keep a snapshot without holding a lock during I/O.
func (s *Store) Get() State {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.state
}

// Opening the desktop program must not invalidate the form's settings revision.
func (s *Store) SetSettingsOpened(opened bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.state
	if next.SettingsOpened == opened {
		return nil
	}
	next.SettingsOpened = opened
	if err := s.replace("settings.json", next); err != nil {
		return err
	}
	s.state = next
	return nil
}

func (s *Store) save(next State) error {
	changedKey := next.Secrets != s.state.Secrets
	if changedKey {
		if err := s.replace("secrets.json", next.Secrets); err != nil {
			return err
		}
	}
	if !reflect.DeepEqual(next.Settings, s.state.Settings) || !reflect.DeepEqual(next.Pins, s.state.Pins) {
		if err := s.replace("settings.json", next); err != nil {
			if changedKey && s.state.PrivateKey != "" {
				return errors.Join(err, s.replace("secrets.json", s.state.Secrets))
			}
			return err
		}
	}
	next.Revision = rand.Text()
	s.state = next
	return nil
}

func (s *Store) Rotate() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.state
	next.IndexMeshKey = rand.Text()
	if err := s.save(next); err != nil {
		return "", err
	}
	return next.IndexMeshKey, nil
}

func (s *Store) SetProwlarr(revision, base, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.state
	if next.Revision != revision {
		return ErrConflict
	}
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	if base == "" {
		return errors.New("enter the Prowlarr base URL")
	}
	if next.ProwlarrURL != base {
		if key == "" {
			return errors.New("supply a new Prowlarr key when changing the server")
		}
		next.ProwlarrURL, next.ProwlarrFor, next.ProwlarrKey = base, base, ""
		next.Peers = slices.Clone(next.Peers)
		for i := range next.Peers {
			next.Peers[i].Indexers = nil
		}
		next.Pins, next.Indexers = map[int]string{}, nil
	}
	if key != "" {
		next.ProwlarrKey = key
	}
	if err := next.validate(); err != nil {
		return err
	}
	return s.save(next)
}

// Reconcile only a successful discovery from the same Prowlarr installation.
func (s *Store) Reconcile(before State, list []Indexer) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.state
	if before.ProwlarrURL != next.ProwlarrURL || before.ProwlarrKey != next.ProwlarrKey {
		return ErrConflict
	}
	if slices.Equal(next.Indexers, list) && next.Indexers != nil {
		return nil
	}
	next.Indexers = list
	next.Peers = slices.Clone(next.Peers)
	next.Pins = make(map[int]string)
	for i, peer := range next.Peers {
		next.Peers[i].Indexers = nil
		for _, source := range list {
			if source.Pin == s.state.Pins[source.ID] && slices.Contains(peer.Indexers, source.ID) {
				next.Peers[i].Indexers = append(next.Peers[i].Indexers, source.ID)
				next.Pins[source.ID] = source.Pin
			}
		}
	}
	return s.save(next)
}

type Configure func(reachable bool, peers []Connection) error

func (s *Store) SetPeers(revision string, reachable bool, peers []Peer, configure Configure) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.state
	if next.Revision != revision {
		return ErrConflict
	}
	next.Reachable, next.Peers = reachable, peers
	next.Pins = make(map[int]string)
	available := make(map[int]string)
	for _, src := range next.Indexers {
		available[src.ID] = src.Pin
	}
	for i, peer := range peers {
		slices.Sort(peer.Indexers)
		for _, id := range peer.Indexers {
			pin := available[id]
			// Before the first refresh after a restart, allow retaining existing grants only.
			if next.Indexers == nil && slices.ContainsFunc(s.state.Peers, func(old Peer) bool {
				return old.PublicKey == peer.PublicKey && slices.Contains(old.Indexers, id)
			}) {
				pin = s.state.Pins[id]
			}
			if pin == "" {
				return errors.New("refresh Prowlarr and select only available indexers")
			}
			next.Pins[id] = pin
		}
		next.Peers[i].Forward = slices.DeleteFunc(peer.Forward, func(key string) bool {
			exists := func(p Peer) bool { return p.PublicKey == key }
			return slices.ContainsFunc(s.state.Peers, exists) && !slices.ContainsFunc(peers, exists)
		})
	}
	if err := next.validate(); err != nil {
		return err
	}
	if err := configure(reachable, next.Connections()); err != nil {
		return err
	}
	if err := s.save(next); err != nil {
		return errors.Join(err, configure(s.state.Reachable, s.state.Connections()))
	}
	return nil
}
