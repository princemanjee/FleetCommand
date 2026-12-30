S=$1; N=$2; shift 2
for i in 1 2 3 4 5; do rm -f $S/alive1/*; mkdir -p $S/$N; bun dev/real.ts $S/$N --nostall "$@" > $S/$N.log 2>&1; grep -q STALLED $S/$N/heap.txt || break; echo "try $i stalled"; done
date; grep -v trace $S/$N/heap.txt | tail -9 | cut -c1-200
