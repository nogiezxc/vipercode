# App icons

`icons/<channel>/` is the source of truth. `script/copy-icons.ts` copies the
selected channel's set into `resources/icons` on every build and every pack, so
anything edited directly in `resources/icons` is overwritten.

## Regenerating

The whole set — `icon.ico`, `icon.icns`, the flat PNGs and the Windows Store
logos — is drawn from one geometry in `script/viper-icons.py` and written to
all three channel folders at once:

```
python script/viper-icons.py
```

Frames are authored on a 1024-unit grid: a 896-unit rounded tile at 64,64 with
a 224-unit corner radius and a venom-green hairline rim, carrying the viper
strike from `packages/app/src/shell/vipercode/owl.tsx` (tile `#0c130a`, facet
`#142010`, a `#3d6b2a`→`#a4e05a` body, a `#8fd44a`→`#c4f074` head and a
`#e02416` tongue). Below 48px the facets and tongue drop out and the body
thickens, because the full mark turns to mush at that size.

## Formats

- `icon.ico` — 16/24/32/48/64/128/256, PNG-compressed frames.
- `icon.icns` — 16/32/128/256/512/1024, PNG-compressed entries.
- flat PNGs — 32, 64, 128, 256, 512 and the Windows Store tile set.
- `ios/` and `android/` — the AppIcon and launcher sets for the mobile shells.

Every channel folder holds the same frames; only the accent could differ by
channel later, so the generator takes no arguments today and writes all three.
