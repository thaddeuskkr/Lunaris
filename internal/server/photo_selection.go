package server

import (
	"net/url"
	"strings"
)

func listingSelection(q url.Values) *photoSelection {
	if by := q.Get("photoSelect"); by != "" {
		return newPhotoSelection(by, strings.TrimSpace(q.Get("value")))
	}
	return nil
}

// Selection narrows the current listing after its own filters. In particular,
// selecting a tag in a folder must not turn that listing into a recursive search.
type photoSelection struct {
	by, value string
	options   *photoOptions
	spelling  map[string]string
}

type photoOptions struct {
	Flags    map[string]int `json:"flags"`
	Colours  map[string]int `json:"colours"`
	Tags     map[string]int `json:"tags"`
	MoreTags bool           `json:"moreTags"`
}

func newPhotoSelection(by, value string) *photoSelection {
	s := &photoSelection{by: by, value: value}
	switch by {
	case "options":
		s.options = &photoOptions{Flags: map[string]int{}, Colours: map[string]int{}, Tags: map[string]int{}}
		s.spelling = map[string]string{}
	case "tag":
		require(validTag(value), 400, "Enter a tag of up to 80 characters")
		s.value = foldPath(value)
	case "colour":
		require(value != "" && validColour(value), 400, "Choose a label colour")
	case "flag":
		require(value == "unflagged" || (value != "" && validFlag(value)), 400, "Choose a photo flag")
	default:
		fail(400, "Select files by tag, colour or photo flag")
	}
	return s
}

func (s *photoSelection) include(it item) bool {
	m := it.markings()
	if m == nil {
		return false
	}
	flag := m.Flag
	if flag == "" {
		flag = "unflagged"
	}
	switch s.by {
	case "flag":
		return it.Photo != nil && flag == s.value
	case "colour":
		return m.Colour == s.value
	case "tag":
		return m.hasTag(s.value, true)
	}

	// Count across all pages without retaining the files or allocating IDs.
	// A tag present in both metadata sources counts once per visible file.
	o := s.options
	if it.Photo != nil {
		o.Flags[flag]++
	}
	if m.Colour != "" {
		o.Colours[m.Colour]++
	}
	for _, tag := range mergeTags(m.Tags, m.Embedded) {
		key := foldPath(tag)
		name, ok := s.spelling[key]
		if !ok {
			// Bound the suggestions, not exact selection by a typed name.
			if len(s.spelling) >= 200 {
				o.MoreTags = true
				continue
			}
			name = tag
			s.spelling[key] = name
		}
		o.Tags[name]++
	}
	return false
}
