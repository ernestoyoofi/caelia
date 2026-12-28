// Package hub fans out realtime events to WebSocket clients and tracks
// which sessions (JWT ids) are connected, so logout can close exactly the
// connections of the revoked session and presence counts stay accurate.
package hub

import (
	"sync"

	"github.com/coder/websocket"
)

type client struct {
	ch   chan []byte
	conn *websocket.Conn
	jti  string
}

type Hub struct {
	mu      sync.Mutex
	clients map[chan []byte]*client
}

func New() *Hub { return &Hub{clients: map[chan []byte]*client{}} }

// Subscribe registers a connected events client for the given session.
func (h *Hub) Subscribe(conn *websocket.Conn, jti string) chan []byte {
	c := make(chan []byte, 64)
	h.mu.Lock()
	h.clients[c] = &client{ch: c, conn: conn, jti: jti}
	h.mu.Unlock()
	return c
}

func (h *Hub) Unsubscribe(c chan []byte) {
	h.mu.Lock()
	delete(h.clients, c)
	h.mu.Unlock()
}

func (h *Hub) Count() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.clients)
}

// CloseByJTI closes every events connection authenticated with the given
// session id (used on logout so stale devices disappear immediately).
func (h *Hub) CloseByJTI(jti string) {
	h.mu.Lock()
	var conns []*websocket.Conn
	for _, cl := range h.clients {
		if cl.jti == jti && cl.conn != nil {
			conns = append(conns, cl.conn)
		}
	}
	h.mu.Unlock()
	for _, c := range conns {
		_ = c.CloseNow()
	}
}

func (h *Hub) Broadcast(b []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.clients {
		select {
		case c <- b:
		default: // slow client: drop instead of blocking the producer
		}
	}
}
