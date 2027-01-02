package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Old or minimal builds may lack seekable descriptors and the encoders.
// Never fall back to opening a path supplied by the media or the client.
func (m *mediaService) checkCodecs() {
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	offers := func(tool, option string, names ...string) bool {
		if tool == "" {
			return false
		}
		b, err := mediaCommand(ctx, nil, tool, "-v", "error", option).Output()
		if err != nil {
			return false
		}
		available := strings.Fields(string(b))
		for _, name := range names {
			if !slices.Contains(available, name) {
				return false
			}
		}
		return true
	}
	if !offers(m.ffprobe, "-protocols", "fd") {
		m.ffprobe = ""
	}
	if !offers(m.ffmpeg, "-protocols", "fd") {
		m.ffmpeg = ""
	}
	m.conversion = offers(m.ffmpeg, "-encoders", "libmp3lame", "libx264", "aac")
}

// Demux only single-file formats, never playlists or concatenations. "fd:"
// refers to the already-open regular file on stdin. Seekable MP4s work even
// with the index at the end. Neither filenames nor request strings become
// arguments, and nested file/network protocols are unavailable.
func ffInput() []string {
	return []string{"-v", "error", "-max_alloc", "134217728", "-protocol_whitelist", "fd",
		"-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mpeg,mpegts,m4v,avi,asf,flac,wav,ogg,mp3,aac,aiff,webp_pipe,tiff_pipe,jpeg_pipe,png_pipe",
		"-probesize", "8388608", "-analyzeduration", "5000000", "-threads", "1", "-max_pixels", "48000000", "-i", "fd:"}
}

func mediaCommand(ctx context.Context, f *os.File, tool string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, tool, args...)
	if f != nil {
		cmd.Stdin = f
	}
	cmd.Dir = "/"
	cmd.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C"}
	return cmd
}

func mediaOutput(ctx context.Context, f *os.File, tool string, timeout time.Duration, limit int64, args ...string) []byte {
	if tool == "" || ctx.Err() != nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	// Passing an open FD to a subprocess shares the seek offset.
	pos, err := f.Seek(0, io.SeekCurrent)
	if err != nil {
		return nil
	}
	defer f.Seek(pos, io.SeekStart)
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		return nil
	}
	cmd := mediaCommand(ctx, f, tool, args...)
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil
	}
	if cmd.Start() != nil {
		return nil
	}
	b, err := io.ReadAll(io.LimitReader(out, limit+1))
	if err != nil || int64(len(b)) > limit {
		cancel()
		cmd.Wait()
		return nil
	}
	if cmd.Wait() != nil {
		return nil
	}
	return b
}

func (m *mediaService) cameraProbe(ctx context.Context, f *os.File, meta *mediaMetadata) {
	st, e := f.Stat()
	if e != nil || st.Size() > 256<<20 {
		return
	}
	raw := mediaOutput(ctx, f, m.exiftool, 5*time.Second, 32<<10, "-config", "", "-json", "-n", "-Make", "-Model", "-LensModel", "-DateTimeOriginal", "-FNumber", "-ExposureTime", "-FocalLength", "-ISO", "-ImageWidth", "-ImageHeight", "-Orientation", "-IPTC:Keywords", "-XMP-dc:Subject", "-")
	var data []struct {
		Keywords, Subject                         json.RawMessage
		Make, Model, LensModel, DateTimeOriginal  string
		FNumber, ExposureTime, FocalLength        float64
		ISO, ImageWidth, ImageHeight, Orientation int
	}
	if json.Unmarshal(raw, &data) != nil || len(data) == 0 {
		return
	}
	p := data[0]
	for _, field := range []json.RawMessage{p.Keywords, p.Subject} {
		var terms []string
		if json.Unmarshal(field, &terms) != nil {
			var single string
			if json.Unmarshal(field, &single) == nil {
				terms = []string{single}
			}
		}
		for _, t := range terms {
			meta.keyword(t)
		}
	}
	meta.photo(p.Make, p.Model, p.LensModel, p.DateTimeOriginal, p.FNumber, p.ExposureTime, p.FocalLength, p.ISO)
	meta.Width, meta.Height, meta.orientation = p.ImageWidth, p.ImageHeight, p.Orientation
}

func (m *mediaService) probe(ctx context.Context, f *os.File, meta *mediaMetadata) {
	args := append(ffInput(), "-show_entries", "format=duration:format_tags=title,artist,album,creation_time:stream=codec_name,codec_type,width,height:stream_disposition=attached_pic:stream_tags=title,artist,album", "-of", "json")
	b := mediaOutput(ctx, f, m.ffprobe, 6*time.Second, 64<<10, args...)
	type mediaTags struct {
		Title, Artist, Album string
		Created              string `json:"creation_time"`
	}
	var info struct {
		Streams []struct {
			Codec         string `json:"codec_name"`
			Type          string `json:"codec_type"`
			Width, Height int
			Disposition   struct {
				Picture int `json:"attached_pic"`
			}
			Tags mediaTags
		}
		Format struct {
			Duration string
			Tags     mediaTags
		}
	}
	if json.Unmarshal(b, &info) != nil {
		return
	}
	tags := info.Format.Tags
	for _, stream := range info.Streams {
		if stream.Disposition.Picture != 0 {
			if meta.Cover != nil {
				*meta.Cover = true
			}
			continue
		}
		if stream.Type == "audio" && meta.Codec == "" {
			meta.Codec = cleanMediaTag(stream.Codec)
			// Ogg and Opus often store tags on the audio stream.
			if tags.Title == "" {
				tags.Title = stream.Tags.Title
			}
			if tags.Artist == "" {
				tags.Artist = stream.Tags.Artist
			}
			if tags.Album == "" {
				tags.Album = stream.Tags.Album
			}
		}
		if stream.Type == "video" {
			meta.Codec = cleanMediaTag(stream.Codec)
			meta.Width, meta.Height = stream.Width, stream.Height
			break
		}
	}
	if seconds, err := strconv.ParseFloat(info.Format.Duration, 64); err == nil && seconds > 0 && seconds < 1e10 {
		meta.Duration = seconds
	}
	meta.Title, meta.Artist, meta.Album = cleanMediaTag(tags.Title), cleanMediaTag(tags.Artist), cleanMediaTag(tags.Album)
	if t, err := time.Parse(time.RFC3339, tags.Created); err == nil && meta.Captured == "" {
		meta.Captured = t.Format(time.RFC3339)
	}
}

// Progressive streams deliberately don't advertise ranges or lengths. Don't
// send 200 until the encoder produces bytes. Stop conversion on disconnect.
func (m *mediaService) stream(w http.ResponseWriter, r *http.Request, f *os.File, audio bool) {
	require(m.conversion, 415, "Media conversion is disabled")
	mime := "video/mp4"
	args := ffInput()
	if q := r.URL.Query(); q.Has("startMs") {
		ms, err := strconv.ParseUint(q.Get("startMs"), 10, 32)
		require(audio && err == nil, 400, "Invalid audio start time")
		// Seek the open input before encoding. The MP3 response is still sequential.
		args = append([]string{"-ss", strconv.FormatUint(ms, 10) + "ms"}, args...)
	}
	args = append(args, "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1", "-threads", "2")
	if audio {
		mime = "audio/mpeg"
		args = append(args, "-vn", "-map", "0:a:0", "-ac", "2", "-c:a", "libmp3lame", "-b:a", "192k", "-f", "mp3", "pipe:1")
	} else {
		args = append(args, "-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
			"-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "24", "-g", "48", "-c:a", "aac", "-ac", "2", "-f", "mp4",
			"-movflags", "frag_keyframe+empty_moov+default_base_moof", "pipe:1")
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Accept-Ranges", "none")
	if r.Method == http.MethodHead {
		return
	}
	select {
	case m.streams <- struct{}{}:
		defer func() { <-m.streams }()
	default:
		fail(429, "Media conversion busy, try again soon")
	}
	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Hour)
	defer cancel()
	cmd := mediaCommand(ctx, f, m.ffmpeg, args...)
	out, err := cmd.StdoutPipe()
	check(err)
	require(cmd.Start() == nil, 503, "Media converter unavailable")
	defer func() { cancel(); cmd.Wait() }()
	controller := http.NewResponseController(w)
	defer controller.SetWriteDeadline(time.Time{})
	buf := make([]byte, 64<<10)
	started := false
	for {
		n, e := out.Read(buf)
		if n > 0 {
			_ = controller.SetWriteDeadline(time.Now().Add(time.Minute))
			if _, err = w.Write(buf[:n]); err != nil {
				return
			}
			if !started {
				_ = controller.Flush()
				started = true
			}
		}
		if e != nil {
			break
		}
	}
	require(started, 415, "This file cannot be converted")
}
