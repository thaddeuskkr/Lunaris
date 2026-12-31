package server

import (
	"bytes"
	"cmp"
	_ "embed"
	"fmt"
	"html/template"
	"math"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net/mail"
	"net/textproto"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

//go:embed email.html
var emailHTML string

var emailTemplate = template.Must(template.New("email").Parse(emailHTML))

type shareNotification struct {
	from, path, id, kind string
	folder               bool
	total                int
}

// Both alternatives use the same content and signed-in destination. Only the
// basename of a single item, never the drive or parent path, goes into mail.
type emailContent struct {
	Subject, Title, Summary     string
	Icon, Action, Link, Initial string
	photo                       []byte
}

func (s shareNotification) content(site string) emailContent {
	inbox := site + "/shared"
	item := "file"
	if s.folder {
		item = "folder"
	}
	first, _ := utf8.DecodeRuneInString(s.from)
	content := emailContent{Title: path.Base(s.path), Icon: item, Link: inbox, Initial: string(unicode.ToUpper(first))}
	switch {
	case s.kind == "transfer":
		content.Subject = "Ownership transfer requested"
		content.Summary = s.from + " wants to transfer ownership of this " + item + " to you."
		content.Action = "Review request"
	case s.total > 1:
		content.Subject = "New shared items"
		content.Title = fmt.Sprintf("%d files", s.total)
		content.Summary = s.from + " shared these files with you."
		content.Icon = "files"
		content.Action = "View shared files"
	default:
		content.Subject = "An item was shared with you"
		content.Summary = s.from + " shared this " + item + " with you."
		content.Action = "Open " + item
		content.Link += "/" + s.id
	}
	return content
}

func testEmail(a Appearance) emailContent {
	return emailContent{
		Subject: cmp.Or(a.AppName, "Lunaris") + " test email",
		Title:   "Test email delivered",
		Summary: "Your SMTP server sent this message successfully.",
		Icon:    "test",
	}
}

type emailAccent struct{ Fill, Ink string }

// Match the workspace's choice of black or white text in web/src/palette.ts.
func buttonAccent(hex string) emailAccent {
	if !color.MatchString(hex) {
		hex = defaultAccent
	}
	channel := func(start int) float64 {
		n, _ := strconv.ParseUint(hex[start:start+2], 16, 8)
		c := float64(n) / 255
		if c <= 0.04045 {
			return c / 12.92
		}
		return math.Pow((c+0.055)/1.055, 2.4)
	}
	if 0.2126*channel(1)+0.7152*channel(3)+0.0722*channel(5) > 0.18 {
		return emailAccent{hex, "#000000"}
	}
	return emailAccent{hex, "#ffffff"}
}

func (c mailSettings) message(to string, a Appearance, content emailContent) []byte {
	view := struct {
		emailContent
		App, Hint, PhotoID string
		Orbit              bool
		Light, Dark        emailAccent
	}{
		emailContent: content,
		App:          cmp.Or(a.AppName, "Lunaris"),
		Orbit:        a.Icon == "" && a.DarkIcon == "",
		Light:        buttonAccent(a.Accent),
		Dark:         buttonAccent(a.DarkAccent),
	}
	plain := view.App + "\n\n" + view.Title + "\n" + view.Summary
	if view.Link != "" {
		view.Hint = "Sign in with the account linked to this email."
		plain += "\n\n" + view.Hint + "\n" + view.Action + "\n" + view.Link
	}

	var b bytes.Buffer
	from := (&mail.Address{Name: c.Sender, Address: c.From}).String()
	parts := multipart.NewWriter(&b)
	fmt.Fprintf(&b, "From: %s\r\nTo: <%s>\r\nSubject: %s\r\nDate: %s\r\nMessage-ID: <%s@%s>\r\nMIME-Version: 1.0\r\n",
		from, to, mime.QEncoding.Encode("UTF-8", view.Subject), time.Now().Format(time.RFC1123Z), token(), c.From[strings.LastIndex(c.From, "@")+1:])
	fmt.Fprintf(&b, "Content-Type: multipart/alternative; boundary=%q\r\n\r\n", parts.Boundary())
	part := func(parent *multipart.Writer, typ string) *quotedprintable.Writer {
		w, err := parent.CreatePart(textproto.MIMEHeader{
			"Content-Type":              {typ + "; charset=utf-8"},
			"Content-Transfer-Encoding": {"quoted-printable"},
		})
		check(err)
		return quotedprintable.NewWriter(w)
	}
	text := part(parts, "text/plain")
	_, err := text.Write([]byte(plain))
	check(err)
	check(text.Close())
	body := parts
	if len(content.photo) != 0 {
		view.PhotoID = token() + "@lunaris"
		body = relatedHTML(parts)
	}
	html := part(body, "text/html")
	check(emailTemplate.Execute(html, view))
	check(html.Close())
	if body != parts {
		writeMailPhoto(body, view.PhotoID, content.photo)
		check(body.Close())
	}
	check(parts.Close())
	return b.Bytes()
}
