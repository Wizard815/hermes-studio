package getmytools

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"sync"
)

// Memory is what the picker learned across chats: for each ask word, which
// tools were handed for it and then used (+1) or given back unused (-0.5).
// It keeps words and tool names only, never tool arguments or results.
// A nil Memory learns nothing.
type Memory struct {
	path string
	mu   sync.Mutex
	data memData
}

type memData struct {
	Words map[string]map[string]float64 `json:"words"`
	Used  map[string]int                `json:"used"`
}

// OpenMemory reads <dir>/memory.json (a missing file is an empty memory).
func OpenMemory(dir string) *Memory {
	m := &Memory{path: filepath.Join(dir, "memory.json")}
	if b, err := os.ReadFile(m.path); err == nil {
		_ = json.Unmarshal(b, &m.data)
	}
	return m
}

func (m *Memory) hint(words []string) map[string]float64 {
	out := map[string]float64{}
	if m == nil {
		return out
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, w := range words {
		for t, v := range m.data.Words[w] {
			out[t] += v
		}
	}
	return out
}

// Learn adds weight to the tool for the ask's words: +1 when it was used, -0.5 when it went back unused.
func (m *Memory) Learn(want, tool string, used bool) {
	if m == nil || tool == "" {
		return
	}
	d := 1.0
	if !used {
		d = -0.5
	}
	m.mu.Lock()
	if m.data.Words == nil {
		m.data.Words = map[string]map[string]float64{}
	}
	if m.data.Used == nil {
		m.data.Used = map[string]int{}
	}
	for _, w := range Unique(Words(want)) {
		if m.data.Words[w] == nil {
			m.data.Words[w] = map[string]float64{}
		}
		v := m.data.Words[w][tool] + d
		if v > 20 {
			v = 20
		}
		if v <= -3 {
			v = -3
		}
		m.data.Words[w][tool] = v
	}
	if used {
		m.data.Used[tool]++
	}
	b, _ := json.MarshalIndent(m.data, "", " ")
	m.mu.Unlock()
	m.save(b)
}

func (m *Memory) save(b []byte) {
	_ = os.MkdirAll(filepath.Dir(m.path), 0o700)
	tmp := m.path + ".tmp"
	if os.WriteFile(tmp, b, 0o600) == nil {
		_ = os.Rename(tmp, m.path)
	}
}

// Top is the most used tools, most first.
func (m *Memory) Top(n int) []string {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []string
	for t := range m.data.Used {
		out = append(out, t)
	}
	sort.Slice(out, func(i, j int) bool {
		if m.data.Used[out[i]] != m.data.Used[out[j]] {
			return m.data.Used[out[i]] > m.data.Used[out[j]]
		}
		return out[i] < out[j]
	})
	if len(out) > n {
		out = out[:n]
	}
	return out
}

// Forget wipes what was learned.
func (m *Memory) Forget() error {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	m.data = memData{}
	m.mu.Unlock()
	err := os.Remove(m.path)
	if os.IsNotExist(err) {
		return nil
	}
	return err
}
