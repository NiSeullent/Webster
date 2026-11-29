# OG card fonts

`NotoSansKR-Bold-subset.ttf.gz` — Noto Sans KR Bold (© 2014-2021 Adobe, SIL Open Font License 1.1, see `OFL.txt`),
subset for the Open Graph card renderer (`../cardimg.go`, ADR-0845). It is embedded into the server binary and
gunzipped once on first use.

Source: npm `@expo-google-fonts/noto-sans-kr@0.4.4`, file `700Bold/NotoSansKR_700Bold.ttf`
(sha256 `c76f806dc46b8e7981410cb083801f7f124b7f8bc0d181cdae80e78f16d0e9cc`). The family name is "Noto Sans KR"; the OFL Reserved Font Name ("Source") is not used.

Subset (fonttools 4.55.3):

```sh
pyftsubset NotoSansKR_700Bold.ttf \
  --unicodes="U+0020-007E,U+00A0-00FF,U+1100-11FF,U+3000-30FF,U+3130-318F,U+AC00-D7A3,U+FF00-FFEF,U+2010-206F,U+20A9,U+2190-21FF,U+25A0-25FF" \
  --layout-features='kern,liga,ccmp,ljmo,vjmo,tjmo' --no-hinting --name-IDs='*' --name-languages='*' \
  --output-file=NotoSansKR-Bold-subset.ttf
gzip -9 -n NotoSansKR-Bold-subset.ttf
```

Coverage: Basic Latin, Latin-1, all 11 172 Hangul syllables, Hangul Jamo and compatibility Jamo, CJK symbols and
punctuation, Hiragana and Katakana, half/full-width forms, general punctuation, arrows and geometric shapes.
Not covered (dropped from the card rather than drawn as tofu): CJK ideographs (Hanja/Kanji/Hanzi) and emoji.
