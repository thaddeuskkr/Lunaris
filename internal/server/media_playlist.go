package server

import (
	"database/sql"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"unicode/utf8"
)

// M3U8 here means a track list, not a stream manifest. Resolve relative paths
// inside the playlist's drive only. Never follow a link or request a URL.
func localTrack(folder, line string) string {
	line = strings.ReplaceAll(line, "\\", "/")
	if line == "" || strings.HasPrefix(line, "/") || strings.Contains(strings.SplitN(line, "/", 2)[0], ":") || mediaType(line) != "audio" {
		return ""
	}
	p := path.Join(folder, line)
	if len(p) > 4096 || p == ".." || strings.HasPrefix(p, "../") {
		return ""
	}
	for _, part := range strings.Split(p, "/") {
		if !safeName(part) {
			return ""
		}
	}
	return p
}

func (s *Server) playlist(w http.ResponseWriter, r *http.Request, u user) {
	v, p, st := s.linkedItem(u, r.PathValue("id"), List|Read)
	tracks, skipped := readPlaylist(r, v, p, st, func(name string) string { return name })
	s.tx(func(t *sql.Tx) {
		for i := range tracks {
			tracks[i].ID = fileID(t, v.ID, tracks[i].Path)
		}
	})
	respond(w, object{"tracks": tracks, "skipped": skipped})
}

// Only resolve local audio that is also in the caller's browsing scope.
func readPlaylist(r *http.Request, v volume, p string, st fs.FileInfo, visible func(string) string) ([]item, int) {
	ext := strings.ToLower(path.Ext(p))
	require(!st.IsDir() && (ext == ".m3u8" || ext == ".m3u"), 415, "Choose a playlist")
	const limit = 2 << 20
	require(st.Size() <= limit, 413, "Playlists are limited to 2 MiB")
	f, e := v.Root.Open(p)
	check(e)
	defer f.Close()
	opened, e := f.Stat()
	check(e)
	require(linkIdentity(st) == linkIdentity(opened), 409, "Playlist changed")
	data, e := io.ReadAll(io.LimitReader(f, limit+1))
	check(e)
	require(len(data) <= limit && utf8.Valid(data), 415, "Choose a UTF-8 playlist under 2 MiB")
	tracks := []item{}
	skipped := 0
	for line := range strings.SplitSeq(strings.TrimPrefix(string(data), "\uFEFF"), "\n") {
		check(r.Context().Err())
		line = strings.TrimSuffix(line, "\r")
		require(!strings.HasPrefix(line, "#EXT-X-"), 415, "Streaming playlists cannot be opened as local tracks")
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		require(len(tracks)+skipped < 5000, 413, "Playlists are limited to 5,000 tracks")
		name := localTrack(parent(p), line)
		if name != "" && v.permits(name, v.required|List|Read) {
			rel := visible(name)
			if rel == "" {
				skipped++
				continue
			}
			if info, err := sharedFile(v.Root, name); err == nil && info != nil {
				tracks = append(tracks, item{Path: rel, Name: path.Base(rel), Size: info.Size(), Modified: info.ModTime().UnixMilli()})
				continue
			}
		}
		skipped++
	}
	return tracks, skipped
}
