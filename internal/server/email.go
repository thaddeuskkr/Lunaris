package server

import (
	"crypto/tls"
	"database/sql"
	"encoding/json"
	"fmt"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"path"
	"strconv"
	"strings"
	"time"
)

type smtpServer struct {
	ID, Host, Security, Username string
	Port                         int
	Password                     string `json:",omitempty"`
	HasPassword                  bool   `json:",omitempty"`
}
type mailSettings struct {
	Revision           int
	Enabled            bool
	From, Sender, Site string
	Servers            []smtpServer
}

func emailAddress(a string) bool {
	parsed, err := mail.ParseAddress(a)
	return err == nil && parsed.Address == a && len(a) <= 254 && strings.IndexFunc(a, func(r rune) bool { return r > 127 }) < 0 && !strings.ContainsAny(a, "\r\n\x00<> ")
}

// Account identity stays keyed by the provider subject or local ID, never email.
// Call inside the same immediate write transaction as the profile update.
func uniqueAddress(t *sql.Tx, uid, address string) {
	if address == "" {
		return
	}
	require(emailAddress(address), 400, "Enter a valid email address")
	var taken bool
	check(t.QueryRow("SELECT EXISTS(SELECT 1 FROM account_addresses WHERE uid<>? AND email=? COLLATE NOCASE)", uid, address).Scan(&taken))
	require(!taken, 409, "That email address belongs to another account.")
}

type mailReader interface{ QueryRow(string, ...any) *sql.Row }

func (s *Server) mailSettings(db mailReader) (cfg mailSettings) {
	cfg.Servers = []smtpServer{}
	var raw string
	err := db.QueryRow("SELECT value FROM settings WHERE key='email'").Scan(&raw)
	if err == sql.ErrNoRows {
		if len(s.Config.origins) > 0 {
			cfg.Site = s.Config.origins[0].String()
		}
		return
	}
	check(err)
	check(json.Unmarshal([]byte(raw), &cfg))
	return
}

func (s *Server) mailView(cfg mailSettings) object {
	for i, h := range cfg.Servers {
		h.HasPassword = h.Password != ""
		h.Password = ""
		cfg.Servers[i] = h
	}
	var pending, failed int
	check(s.db.QueryRow("SELECT count(distinct batch),count(distinct case when attempts>=4 then batch end) FROM share_mail").Scan(&pending, &failed))
	return object{"settings": cfg, "pending": pending - failed, "failed": failed}
}

func (c *mailSettings) validate(old mailSettings) {
	require(c.Revision == old.Revision, 409, "Email settings changed. Reload before saving.")
	c.Revision++
	c.From = strings.TrimSpace(c.From)
	c.Sender = strings.TrimSpace(c.Sender)
	c.Site = strings.TrimSuffix(strings.TrimSpace(c.Site), "/")
	require(c.From == "" && !c.Enabled || emailAddress(c.From), 400, "Enter a valid sender address.")
	require(!strings.ContainsAny(c.Sender, "\r\n\x00") && len(c.Sender) <= 128, 400, "Enter a valid sender name.")
	if c.Site != "" {
		scheme, host, _ := strings.Cut(c.Site, "://")
		require((scheme == "http" || scheme == "https") && canonicalHost(host, scheme) != "", 400, "Use a site address such as https://files.example.com without a path.")
	}
	require(!c.Enabled || c.Site != "", 400, "Enter the site address recipients use to open Lunaris.")
	require(len(c.Servers) <= 10 && (!c.Enabled || len(c.Servers) > 0), 400, "Add between one and ten SMTP servers to enable email.")
	if c.Servers == nil {
		c.Servers = []smtpServer{}
	}
	prior := map[string]smtpServer{}
	for _, h := range old.Servers {
		prior[h.ID] = h
	}
	for i, h := range c.Servers {
		h.Host = strings.TrimSpace(h.Host)
		h.Username = strings.TrimSpace(h.Username)
		ip := net.ParseIP(h.Host)
		require((ip != nil || (!strings.Contains(h.Host, ":") && canonicalHost(h.Host, "https") != "")) && h.Port > 0 && h.Port <= 65535, 400, "Enter an SMTP host and a port from 1 to 65535.")
		require(h.Security == "starttls" || h.Security == "tls" || h.Security == "local" && ip.IsLoopback() && h.Username == "", 400, "Use STARTTLS or TLS. Plain SMTP is limited to a loopback IP without credentials.")
		require(!strings.ContainsAny(h.Username+h.Password, "\r\n\x00") && len(h.Username) <= 254 && len(h.Password) <= 4096, 400, "Invalid SMTP credentials.")
		if h.ID == "" {
			h.ID = token()
		} else {
			prev, ok := prior[h.ID]
			require(ok, 400, "Unknown or duplicate server.")
			delete(prior, h.ID)
			if h.Password == "" && h.Username != "" && prev.Host == h.Host && prev.Port == h.Port && prev.Security == h.Security && prev.Username == h.Username {
				h.Password = prev.Password
			}
		}
		require((h.Username == "") == (h.Password == ""), 400, "Supply both the SMTP username and password. Re-enter the password after changing connection details.")
		h.HasPassword = false
		c.Servers[i] = h
	}
}

func (s *Server) emailRoutes() {
	s.route("GET /api/v1/admin/email", func(w http.ResponseWriter, r *http.Request, u user) {
		respond(w, s.mailView(s.mailSettings(s.db)))
	})
	s.route("PUT /api/v1/admin/email", func(w http.ResponseWriter, r *http.Request, u user) {
		var cfg mailSettings
		decode(r, &cfg)
		s.tx(func(t *sql.Tx) {
			cfg.validate(s.mailSettings(t))
			run(t, "INSERT OR REPLACE INTO settings VALUES('email',?)", jsonText(cfg))
			if !cfg.Enabled {
				run(t, "DELETE FROM share_mail")
			}
		})
		s.audit(u.ID, "Update email settings", "")
		respond(w, s.mailView(cfg))
	})
	s.route("POST /api/v1/admin/email/test", func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct {
			ID, To   string
			Revision int
		}
		decode(r, &in)
		cfg := s.mailSettings(s.db)
		require(cfg.Revision == in.Revision, 409, "Reload the saved email settings first.")
		require(emailAddress(in.To) && emailAddress(cfg.From), 400, "Enter valid sender and recipient addresses.")
		for _, server := range cfg.Servers {
			if server.ID != in.ID {
				continue
			}
			problem := sendMessage(server, cfg.From, in.To, cfg.message(in.To, "Lunaris test email", "This message confirms that Lunaris can send email through this SMTP server."))
			require(problem == "", 502, problem)
			s.audit(u.ID, "Test email delivery", "")
			respond(w, true)
			return
		}
		fail(404, "SMTP server not found")
	})
	s.route("POST /api/v1/admin/email/retry", func(w http.ResponseWriter, r *http.Request, u user) {
		run(s.db, "UPDATE share_mail SET attempts=0, next=0 WHERE attempts>=4")
		s.signalMail()
		respond(w, true)
	})
	s.mailWake = make(chan struct{}, 1)
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		timer := time.NewTicker(30 * time.Second)
		defer timer.Stop()
		for {
			select {
			case <-s.stop:
				return
			case <-s.mailWake:
			case <-timer.C:
			}
			if s.deliverMail() {
				s.signalMail()
			}
		}
	}()
	s.signalMail()
}

func (s *Server) signalMail() {
	select {
	case s.mailWake <- struct{}{}:
	default:
	}
}

// One batch per recipient. Store grant references so revocation also cancels
// outstanding delivery. No file contents or email addresses enter the queue.
func enqueueMail(t *sql.Tx, cfg mailSettings, batch, id, kind string) bool {
	if !cfg.Enabled {
		return false
	}
	res := run(t, `INSERT INTO share_mail(share,batch,kind)
 SELECT d.id,?,? FROM direct_shares d JOIN delivery_addresses a ON a.uid=d.recipient WHERE d.id=?
 ON CONFLICT(share) DO UPDATE SET batch=excluded.batch,kind=excluded.kind,attempts=0,next=0`, batch, kind, id)
	n, err := res.RowsAffected()
	check(err)
	return n > 0
}

func (s *Server) deliverMail() (more bool) {
	defer func() {
		if e := recover(); e != nil {
			s.audit("", "Email queue error", "")
		}
	}()
	var batch string
	err := s.db.QueryRow("SELECT batch FROM share_mail WHERE attempts<4 AND next<=? ORDER BY rowid LIMIT 1", now()).Scan(&batch)
	if err == sql.ErrNoRows {
		return false
	}
	check(err)
	cfg := s.mailSettings(s.db)
	if !cfg.Enabled {
		return false
	}
	var to, from, file, id, kind string
	var total, attempts int
	err = s.db.QueryRow(`SELECT a.email,sender.name,f.path,d.id,m.kind,m.attempts,count(*) OVER()
 FROM share_mail m JOIN direct_shares d ON m.share=d.id JOIN files f ON f.id=d.fid
 JOIN delivery_addresses a ON a.uid=d.recipient JOIN users b ON b.id=d.uid JOIN users r ON r.id=d.recipient
 LEFT JOIN direct_shares parent ON parent.id=d.via
 JOIN users sender ON sender.id=CASE WHEN m.kind='transfer' THEN d.uid ELSE coalesce(parent.recipient,d.uid) END
 WHERE m.batch=? AND b.disabled=0 AND r.disabled=0 AND sender.disabled=0 AND (?=0 OR (b.subject IS NOT NULL AND r.subject IS NOT NULL AND sender.subject IS NOT NULL)) LIMIT 1`, batch, s.settings.Load().OIDC.Only).Scan(&to, &from, &file, &id, &kind, &attempts, &total)
	if err == sql.ErrNoRows {
		run(s.db, "DELETE FROM share_mail WHERE batch=?", batch)
		return true
	}
	check(err)
	link := cfg.Site + "/shared/" + id
	subject := "An item was shared with you"
	body := fmt.Sprintf("%s shared %q with you.", from, path.Base(file))
	if total > 1 {
		body = fmt.Sprintf("%s shared %d items with you.", from, total)
		link = cfg.Site + "/shared"
		subject = "New shared items"
	}
	if kind == "transfer" {
		subject = "Ownership transfer requested"
		body = fmt.Sprintf("%s would like to transfer ownership of %q to you. Sign in to review the request.", from, path.Base(file))
		link = cfg.Site + "/shared"
	}
	data := cfg.message(to, subject, body+"\n\nOpen in Lunaris with the account this was shared with.\n"+link)
	if emailAddress(to) {
		for _, h := range cfg.Servers {
			select {
			case <-s.stop:
				return false
			default:
			}
			if sendMessage(h, cfg.From, to, data) == "" {
				run(s.db, "DELETE FROM share_mail WHERE batch=?", batch)
				return true
			}
		}
	}
	run(s.db, "UPDATE share_mail SET attempts=attempts+1,next=? WHERE batch=?", now()+int64(60<<(2*attempts)), batch)
	if attempts == 3 {
		s.audit("", "Share email delivery failed", "")
	}
	return true
}

func (c mailSettings) message(to, subject, body string) []byte {
	var b strings.Builder
	from := (&mail.Address{Name: c.Sender, Address: c.From}).String()
	fmt.Fprintf(&b, "From: %s\r\nTo: <%s>\r\nSubject: %s\r\nDate: %s\r\nMessage-ID: <%s@%s>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n", from, to, mime.QEncoding.Encode("UTF-8", subject), time.Now().Format(time.RFC1123Z), token(), c.From[strings.LastIndex(c.From, "@")+1:])
	q := quotedprintable.NewWriter(&b)
	_, _ = q.Write([]byte(body))
	_ = q.Close()
	return []byte(b.String())
}

// Return stage-specific messages, never provider replies or credentials.
func sendMessage(h smtpServer, from, to string, data []byte) string {
	conn, e := net.DialTimeout("tcp", net.JoinHostPort(h.Host, strconv.Itoa(h.Port)), 6*time.Second)
	if e != nil {
		return "Could not reach the SMTP server. Check the host and port."
	}
	defer conn.Close()
	if conn.SetDeadline(time.Now().Add(15*time.Second)) != nil {
		return "Could not start the SMTP connection."
	}
	config := &tls.Config{ServerName: h.Host, MinVersion: tls.VersionTLS12}
	if h.Security == "tls" {
		conn = tls.Client(conn, config)
	}
	c, e := smtp.NewClient(conn, h.Host)
	if e != nil {
		return "SMTP greeting failed. Check the port and encryption mode."
	}
	defer c.Close()
	if h.Security == "starttls" {
		if ok, _ := c.Extension("STARTTLS"); !ok || c.StartTLS(config) != nil {
			return "STARTTLS failed. Check the server certificate and port."
		}
	}
	if h.Username != "" && c.Auth(smtp.PlainAuth("", h.Username, h.Password, h.Host)) != nil {
		return "SMTP authentication failed. Check the username and password."
	}
	if c.Mail(from) != nil {
		return "The SMTP server rejected the sender address."
	}
	if c.Rcpt(to) != nil {
		return "The SMTP server rejected the recipient."
	}
	out, e := c.Data()
	if e != nil {
		return "The SMTP server refused the message."
	}
	if _, e = out.Write(data); e != nil || out.Close() != nil {
		return "SMTP delivery failed while sending the message."
	}
	_ = c.Quit()
	return ""
}
