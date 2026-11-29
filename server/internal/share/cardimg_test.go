package share

import (
	"bytes"
	"image"
	"image/png"
	"sync"
	"testing"
)

// ink counts pixels in rect that differ from a render of the same card without title/subtitle.
func ink(t *testing.T, in cardInput, rect image.Rectangle) int {
	t.Helper()
	decode := func(c cardInput) image.Image {
		b, err := renderCard(c)
		if err != nil {
			t.Fatal(err)
		}
		img, err := png.Decode(bytes.NewReader(b))
		if err != nil {
			t.Fatal(err)
		}
		return img
	}
	got := decode(in)
	blank := decode(cardInput{Color: in.Color})
	n := 0
	for y := rect.Min.Y; y < rect.Max.Y; y++ {
		for x := rect.Min.X; x < rect.Max.X; x++ {
			r1, g1, b1, _ := got.At(x, y).RGBA()
			r2, g2, b2, _ := blank.At(x, y).RGBA()
			if r1 != r2 || g1 != g2 || b1 != b2 {
				n++
			}
		}
	}
	return n
}

var titleArea = image.Rect(60, 140, cardW-60, 420)

// Korean titles are drawn (they used to be dropped, leaving an empty card), with no glyph missing.
func TestCardRendersHangul(t *testing.T) {
	title := "윤도자기 공방 — 손으로 빚은 그릇"
	fontOnce.Do(loadFonts)
	if fontErr != nil {
		t.Fatal(fontErr)
	}
	chain, err := newChain(72, goBoldFont)
	if err != nil {
		t.Fatal(err)
	}
	defer chain.close()
	if got, ok := chain.drawable(title); !ok || got != title {
		t.Fatalf("glyph coverage: %q ok=%v", got, ok)
	}
	// Every Hangul syllable block (U+AC00–U+D7A3) has a glyph — no tofu for rare syllables either.
	for r := rune(0xAC00); r <= 0xD7A3; r++ {
		if _, _, ok := chain.faceFor(r); !ok {
			t.Fatalf("no glyph for %U", r)
		}
	}
	n := ink(t, cardInput{Title: title, Subtitle: "윤도 · @yoon", Color: "#1F1B2E"}, titleArea)
	if n < 4000 {
		t.Fatalf("Korean title left %d inked pixels in the title area", n)
	}
	// The Korean subtitle is drawn too (not reduced to the @handle).
	sub := ink(t, cardInput{Subtitle: "도예가 윤서연", Color: "#1F1B2E"}, image.Rect(60, 180, cardW-60, 300))
	if sub < 800 {
		t.Fatalf("Korean subtitle left %d inked pixels", sub)
	}
	// A Korean glyph and a blank render differ: compare with the same title in Latin of similar length.
	if latin := ink(t, cardInput{Title: "Yoon Ceramics", Color: "#1F1B2E"}, titleArea); latin < 2000 {
		t.Fatalf("latin title %d", latin)
	}
}

// Mixed scripts: Latin, Hangul and kana are kept; emoji and CJK ideographs (not in the subset) are dropped without
// dropping the rest of the title.
func TestCardFallbackDropsOnlyUncoveredRunes(t *testing.T) {
	fontOnce.Do(loadFonts)
	chain, err := newChain(72, goBoldFont)
	if err != nil {
		t.Fatal(err)
	}
	defer chain.close()
	got, ok := chain.drawable("Café 서울 ✨ カフェ 東京 🍰")
	if ok || got != "Café 서울 カフェ" {
		t.Fatalf("drawable = %q, %v", got, ok)
	}
	if n := ink(t, cardInput{Title: "🍰 서울 카페", Color: "#FFEEDD"}, titleArea); n < 2000 {
		t.Fatalf("title with an emoji left %d inked pixels", n)
	}
}

// Faces are per render: concurrent renders are race-free (run with -race).
func TestCardConcurrentRenders(t *testing.T) {
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if _, err := renderCard(cardInput{Title: "동시 렌더 " + string(rune('A'+i)), Subtitle: "@x", Color: "#334455"}); err != nil {
				t.Error(err)
			}
		}(i)
	}
	wg.Wait()
}
