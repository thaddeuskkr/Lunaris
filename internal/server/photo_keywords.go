package server

import (
	"bytes"
	"encoding/binary"
	"encoding/xml"
	"strings"
	"unicode/utf8"
)

// Only extract the list of subject terms. Other text, including captions,
// locations and private XMP properties, must not enter the index.
func (m *mediaMetadata) keyword(value string) {
	if len(m.Keywords) >= 64 || len(value) > 512 || !utf8.ValidString(value) {
		return
	}
	value = cleanMediaTag(value)
	if validTag(value) {
		for _, t := range m.Keywords {
			if strings.EqualFold(t, value) {
				return
			}
		}
		m.Keywords = append(m.Keywords, value)
	}
}

func (m *mediaMetadata) xmp(data []byte) {
	const rdf = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
	decoder := xml.NewDecoder(bytes.NewReader(data))
	var stack []xml.Name
	var value strings.Builder
	for len(stack) < 32 && len(m.Keywords) < 64 {
		token, e := decoder.Token()
		if e != nil {
			return
		}
		switch t := token.(type) {
		case xml.StartElement:
			stack = append(stack, t.Name)
			value.Reset()
		case xml.CharData:
			if value.Len() <= 512 {
				value.Write(t)
			}
		case xml.EndElement:
			n := len(stack)
			if n >= 3 && t.Name == (xml.Name{Space: rdf, Local: "li"}) && stack[n-2] == (xml.Name{Space: rdf, Local: "Bag"}) && stack[n-3] == (xml.Name{Space: "http://purl.org/dc/elements/1.1/", Local: "subject"}) {
				m.keyword(value.String())
			}
			stack = stack[:n-1]
			value.Reset()
		}
	}
}

// Photoshop APP13 resource 0x0404 contains IPTC IIM records. Read only
// dataset 2:25 (Keywords), with bounds checked before every slice.
func (m *mediaMetadata) iptc(data []byte) {
	for len(data) >= 12 && bytes.HasPrefix(data, []byte("8BIM")) {
		id := binary.BigEndian.Uint16(data[4:])
		pos := 6 + ((int(data[6]) + 2) &^ 1)
		if len(data) < pos+4 {
			return
		}
		size := int(binary.BigEndian.Uint32(data[pos:]))
		data = data[pos+4:]
		if size < 0 || size > len(data) {
			return
		}
		if id == 0x0404 {
			b := data[:size]
			for len(b) >= 5 && b[0] == 0x1c && len(m.Keywords) < 64 {
				n := int(binary.BigEndian.Uint16(b[3:]))
				if n >= 32768 || n > len(b)-5 {
					return
				}
				if b[1] == 2 && b[2] == 25 {
					m.keyword(string(b[5 : 5+n]))
				}
				b = b[5+n:]
			}
		}
		size += size % 2
		if size > len(data) {
			return
		}
		data = data[size:]
	}
}

func (m *mediaMetadata) jpegKeywords(data []byte) {
	if !bytes.HasPrefix(data, []byte{0xff, 0xd8}) {
		return
	}
	const xmp = "http://ns.adobe.com/xap/1.0/\x00"
	const iptc = "Photoshop 3.0\x00"
	for data = data[2:]; len(data) >= 4 && data[0] == 0xff && len(m.Keywords) < 64; {
		n := int(binary.BigEndian.Uint16(data[2:]))
		if n < 2 || n+2 > len(data) || data[1] == 0xda || data[1] == 0xd9 {
			return
		}
		b := data[4 : n+2]
		switch {
		case data[1] == 0xe1 && bytes.HasPrefix(b, []byte(xmp)):
			m.xmp(b[len(xmp):])
		case data[1] == 0xed && bytes.HasPrefix(b, []byte(iptc)):
			m.iptc(b[len(iptc):])
		}
		data = data[n+2:]
	}
}
