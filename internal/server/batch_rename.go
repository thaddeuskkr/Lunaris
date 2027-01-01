package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
)

type renameRequest struct {
	Volume                  string
	Paths                   []string
	Find, Replace, Template string
	Regex                   bool
	Start, Digits           int
	Apply                   string
}

type renameRow struct {
	Before string `json:"before"`
	After  string `json:"after"`
	Error  string `json:"error,omitempty"`
}

var renameSeparators = strings.NewReplacer("/", "-", "\\", "-")
var renameToken = regexp.MustCompile(`\{[A-Za-z]+\}`)
var renameMediaToken = regexp.MustCompile(`\{(artist|title|album|taken|camera|width|height)\}`)

// Use indexed metadata only if the index matches the current file. Never
// interpret markup, slashes or extra substitution syntax in a media tag.
func (s *Server) renameValues(ctx context.Context, v volume, p string, st fs.FileInfo) map[string]string {
	require(v.permits(p, Read), 403, "Read permission required for metadata")
	var m mediaMetadata
	if raw := s.indexedMetadata(ctx, v.ID, p, st); raw != "" {
		check(json.Unmarshal([]byte(raw), &m))
	}
	values := map[string]string{"{artist}": m.Artist, "{album}": m.Album, "{title}": m.Title, "{camera}": m.Camera}
	if len(m.Captured) >= 10 {
		values["{taken}"] = m.Captured[:10]
	}
	if m.Width > 0 && m.Height > 0 {
		values["{width}"] = strconv.Itoa(m.Width)
		values["{height}"] = strconv.Itoa(m.Height)
	}
	for key, value := range values {
		values[key] = renameSeparators.Replace(value)
	}
	return values
}

func (in renameRequest) draft(p string, st fs.FileInfo, index int, re *regexp.Regexp, values map[string]string) renameRow {
	row := renameRow{Before: p}
	name := path.Base(p)
	ext := path.Ext(name)
	if st.IsDir() || name == ext {
		ext = ""
	}
	name = strings.TrimSuffix(name, ext)
	if in.Find != "" {
		if re != nil {
			var out []byte
			pos := 0
			for _, match := range re.FindAllStringSubmatchIndex(name, -1) {
				out = append(out, name[pos:match[0]]...)
				out = re.ExpandString(out, in.Replace, name, match)
				pos = match[1]
				if len(out) > 255 {
					break
				}
			}
			name = string(out) + name[pos:]
		} else {
			name = strings.ReplaceAll(name, in.Find, in.Replace)
		}
	}
	values["{name}"] = name
	values["{ext}"] = ext
	values["{n}"] = fmt.Sprintf("%0*d", in.Digits, in.Start+index)
	values["{date}"] = st.ModTime().UTC().Format("2006-01-02")
	folder := parent(p)
	values["{folder}"] = path.Base(folder)
	if folder == "" {
		values["{folder}"] = ""
	}
	if len(name) > 255 {
		row.Error = "Name too long"
		return row
	}
	result := renameToken.ReplaceAllStringFunc(in.Template, func(token string) string {
		value, ok := values[token]
		if !ok || (value == "" && token != "{ext}" && token != "{name}") {
			row.Error = "Unavailable field " + token
		}
		return value
	})
	if row.Error != "" {
		return row
	}
	target := path.Join(folder, result)
	if !safeName(result) || len(target) > 4096 {
		row.Error = "Invalid or overly long name"
		return row
	}
	row.After = target
	return row
}

// Preview and apply both run the same planner. A stale preview, new collision,
// denied path or invalid row prevents the entire request before the first rename.
func (s *Server) batchRename(w http.ResponseWriter, r *http.Request, u user) {
	var in renameRequest
	decode(r, &in)
	require(len(in.Paths) > 0 && len(in.Paths) <= 5000, 400, "Select 1–5000 items")
	require(in.Start >= 0 && in.Start <= 999999999 && in.Digits >= 0 && in.Digits <= 9, 400, "Invalid numbering")
	require(len(in.Template) > 0 && len(in.Template) <= 255 && len(in.Find) <= 255 && len(in.Replace) <= 255, 400, "Use a template and fields up to 255 bytes")
	var re *regexp.Regexp
	if in.Regex && in.Find != "" {
		var e error
		re, e = regexp.Compile(in.Find)
		require(e == nil, 400, "Invalid regular expression")
	}
	metadata := renameMediaToken.MatchString(in.Template)
	ctx := r.Context()
	if in.Apply != "" {
		s.mu.Lock()
		defer s.mu.Unlock()
	}
	v := s.access(u, in.Volume, List|Write|Move)
	chosen := make(map[string]bool, len(in.Paths))
	for _, p := range in.Paths {
		valid(p)
		require(p != "" && !chosen[p], 400, "Choose distinct items")
		chosen[p] = true
	}
	rows := make([]renameRow, len(in.Paths))
	destinations := make(map[string]int, len(in.Paths))
	h := sha256.New()
	sign := json.NewEncoder(h)
	check(sign.Encode(v.ID))
	check(sign.Encode(v.RulesRevision))
	accessWarning := false
	for i, p := range in.Paths {
		check(ctx.Err())
		require(!selectedParent(chosen, p), 400, "Choose a folder or its contents separately")
		st := v.inspect(p, false)
		if st.IsDir() {
			v.checkTree(ctx, p, v.required, true)
		}
		values := map[string]string{}
		if metadata {
			values = s.renameValues(ctx, v, p, st)
		}
		row := in.draft(p, st, i, re, values)
		if row.Error == "" && row.Before != row.After {
			accessWarning = accessWarning || accessChanges(v, p, row.After)
			v.checkMove(p, row.After)
			if !v.permits(row.After, Write|Move) {
				row.Error = "Destination permission denied"
			} else if v.inspect(row.After, true) != nil {
				row.Error = "Destination exists"
			} else if s.davLocked(v, p, st.IsDir()) {
				require(in.Apply == "", 423, davLockedMessage)
				row.Error = davLockedMessage
			}
			if st.IsDir() {
				v.checkTree(ctx, row.After, Write, false)
			}
			key := foldPath(row.After)
			if previous, exists := destinations[key]; exists {
				row.Error = "Duplicate name"
				rows[previous].Error = row.Error
			}
			destinations[key] = i
		}
		rows[i] = row
		check(sign.Encode([]string{row.Before, row.After, stamp(st)}))
	}
	changes, issues := 0, 0
	for _, row := range rows {
		if row.Error != "" {
			issues++
		} else if row.Before != row.After {
			changes++
		}
	}
	proof := hex.EncodeToString(h.Sum(nil))
	if in.Apply == "" {
		respond(w, object{"rows": rows, "changes": changes, "issues": issues, "proof": proof, "accessWarning": accessWarning})
		return
	}
	require(in.Apply == proof && issues == 0 && changes > 0, 409, "The selection changed. Review a fresh preview.")
	defer s.refreshIndex(v.ID)
	undo := make([]reversal, 0, changes)
	for i, row := range rows {
		if row.Before == row.After {
			continue
		}
		w.Header().Set("X-Lunaris-Failed-Index", strconv.Itoa(i))
		check(ctx.Err())
		s.mutateOne(ctx, u, v, "rename", row.Before, row.After, false)
		undo = append(undo, movedItem(v, v, row.Before, row.After))
	}
	s.saveUndo(w, u, undo)
	w.Header().Del("X-Lunaris-Failed-Index")
	respond(w, true)
}
