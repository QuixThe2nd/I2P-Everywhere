#!/usr/bin/env bash
# Renders the SVG icons to ../icons. Needs ImageMagick 7.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
mkdir -p ../icons

render () {
	# Rasterize large first, so the small sizes are smoothed
	magick -background none -density 1536 "$1.svg" -resize "$2x$2" -strip "PNG32:../icons/$3.png"
}

render icon-enabled 48 icon-48
for state in enabled disabled; do
	for size in 19 38; do
		render "icon-$state" "$size" "icon-$state-$size"
	done
done
