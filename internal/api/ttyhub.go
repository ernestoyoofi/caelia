package api

import (
	"net"
	"sync"
	"time"
)

// ttySession is the shared serial console session for one node. The backend
// holds the single upstream connection to the QEMU serial socket and fans
// output out to every attached WebSocket client, so several devices can
// watch and type into the same console at once (one shared session).
// Late joiners first receive the recent scrollback snapshot.
type ttySession struct {
	uid        string
	conn       net.Conn
	mu         sync.Mutex
	subs       map[chan []byte]struct{}
	scrollback []byte
	done       bool
}

const ttyScrollbackCap = 512 * 1024

func (s *Server) joinTTY(uid string) (*ttySession, chan []byte, []byte, error) {
	s.ttyMu.Lock()
	defer s.ttyMu.Unlock()
	if s.ttySessions == nil {
		s.ttySessions = map[string]*ttySession{}
	}
	sess, ok := s.ttySessions[uid]
	if !ok || sess.done {
		conn, err := net.DialTimeout("unix", s.Runner.SerialPath(uid), 3*time.Second)
		if err != nil {
			return nil, nil, nil, err
		}
		sess = &ttySession{uid: uid, conn: conn, subs: map[chan []byte]struct{}{}}
		s.ttySessions[uid] = sess
		go sess.run(s)
	}
	ch := make(chan []byte, 64)
	sess.mu.Lock()
	sess.subs[ch] = struct{}{}
	snapshot := append([]byte(nil), sess.scrollback...)
	sess.mu.Unlock()
	return sess, ch, snapshot, nil
}

func (s *Server) leaveTTY(sess *ttySession, ch chan []byte) {
	sess.mu.Lock()
	delete(sess.subs, ch)
	empty := len(sess.subs) == 0
	sess.mu.Unlock()
	if empty {
		_ = sess.conn.Close() // run() exits and unregisters the session
	}
}

func (sess *ttySession) run(s *Server) {
	buf := make([]byte, 4096)
	for {
		n, err := sess.conn.Read(buf)
		if n > 0 {
			data := append([]byte(nil), buf[:n]...)
			sess.mu.Lock()
			sess.scrollback = append(sess.scrollback, data...)
			if len(sess.scrollback) > ttyScrollbackCap {
				sess.scrollback = append([]byte(nil), sess.scrollback[len(sess.scrollback)-ttyScrollbackCap:]...)
			}
			subs := make([]chan []byte, 0, len(sess.subs))
			for c := range sess.subs {
				subs = append(subs, c)
			}
			sess.mu.Unlock()
			for _, c := range subs {
				select {
				case c <- data:
				default: // slow client: drop instead of stalling the session
				}
			}
		}
		if err != nil {
			break
		}
	}
	sess.mu.Lock()
	sess.done = true
	subs := make([]chan []byte, 0, len(sess.subs))
	for c := range sess.subs {
		subs = append(subs, c)
	}
	sess.subs = map[chan []byte]struct{}{}
	sess.mu.Unlock()
	for _, c := range subs {
		close(c)
	}
	s.ttyMu.Lock()
	if s.ttySessions[sess.uid] == sess {
		delete(s.ttySessions, sess.uid)
	}
	s.ttyMu.Unlock()
}

func (sess *ttySession) writeInput(data []byte) {
	sess.mu.Lock()
	defer sess.mu.Unlock()
	_, _ = sess.conn.Write(data)
}
