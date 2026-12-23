#!/bin/bash
# capture.sh list <app>                              windows of an app: id, size, title
# capture.sh shot <window id> <out.png> [top] [bottom]  one window at full resolution, without the mouse or any other window
#   top/bottom: points to cut off, e.g. the real browser bar
# capture.sh join <out.png> <top left> <top right> <bottom left> <bottom right>   four zoomed quarters of a page into one picture
# capture.sh clean <out.png> <a.png> <b.png> <c.png>   one picture without the pointer, from three with it in different places
set -e
case "$1" in
list)
  swift - "$2" <<'S'
import CoreGraphics
let want = CommandLine.arguments.last!.lowercased()
for w in CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as! [[String: Any]] {
  guard let o = w["kCGWindowOwnerName"] as? String, o.lowercased().contains(want), w["kCGWindowLayer"] as? Int == 0, let b = w["kCGWindowBounds"] as? [String: Double], b["Height"]! > 200 else { continue }
  print(w["kCGWindowNumber"]!, "\(Int(b["Width"]!))x\(Int(b["Height"]!))", o, "|", w["kCGWindowName"] as? String ?? "")
}
S
  ;;
shot)
  full="$(mktemp -d)/full.png"; trap 'rm -rf "$(dirname "$full")"' EXIT
  mkdir -p "$(dirname "$3")"
  screencapture -x -o -l "$2" "$full"
  [ -s "$full" ] || { echo "Nothing captured. Is the window open, and is Screen Recording allowed for this app?"; exit 1; }
  ffmpeg -v error -y -i "$full" -vf "format=rgb24,crop=iw:ih-2*(${4:-0}+${5:-0}):0:2*${4:-0}" -map_metadata -1 "$3"
  sips -g pixelWidth -g pixelHeight "$3" | tail -2 | tr -d '\n'; echo
  ;;
join)
  [ $# = 6 ] || { echo "join needs an output and four pictures"; exit 1; }
  mkdir -p "$(dirname "$2")"
  n=$(for f in "${@:3}"; do sips -g pixelWidth -g pixelHeight "$f" | tail -2 | tr -d '\n'; echo; done | sort -u | wc -l)
  [ "$n" -eq 1 ] || { echo "The four quarters differ in size"; exit 1; }
  ffmpeg -v error -y -i "$3" -i "$4" -i "$5" -i "$6" -filter_complex "[0][1]hstack[a];[2][3]hstack[b];[a][b]vstack,format=rgb24" -frames:v 1 -map_metadata -1 "$2"
  sips -g pixelWidth -g pixelHeight "$2" | tail -2 | tr -d '\n'; echo
  ;;
clean)
  [ $# = 5 ] || { echo "clean needs an output and three pictures"; exit 1; }
  mkdir -p "$(dirname "$2")"
  ffmpeg -v error -y -i "$3" -i "$4" -i "$5" -filter_complex "[0]format=gbrp[a];[1]format=gbrp[b];[2]format=gbrp[c];[a][b][c]xmedian=inputs=3,format=rgb24" -frames:v 1 -map_metadata -1 "$2"
  ;;
*) sed -n 2,6p "$0"; exit 1 ;;
esac
