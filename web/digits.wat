;; Fixed-width ASCII cells end in NUL. The first 128 bytes hold the
;; query, then the cells, zero padding for vector loads and a row bitmap.
(module
  (memory (export "memory") 1)
  ;; UTF-8 key lists written by sharedLexicon. Count unescaped quotes to
  ;; map byte matches onto dictionary ordinals. The caller restricts the
  ;; needle to letters, digits and spaces, reserves 128 bytes for it and pads the data.
  ;; A backslash anywhere requires the regular JSON decoder instead.
  (func (export "dictionary") (param $size i32) (param $len i32) (param $boundary i32) (param $out i32) (result i32)
    (local $p i32) (local $count i32) (local $quotes i32) (local $bits i32)
    (local $bit i32) (local $id i32) (local $at i32) (local $i i32) (local $addr i32)
    (local $chunk v128) (local $a v128) (local $b v128) (local $c v128)
    (local $last i32)
    (local.set $last (i32.sub (local.get $len) (i32.const 1)))
    (local.set $a (v128.load8_splat (i32.const 0)))
    (local.set $b (v128.load8_splat (i32.const 1)))
    (local.set $c (v128.load8_splat (local.get $last)))
    (loop $next
      (local.set $chunk (v128.load offset=128 (local.get $p)))
      (if (v128.any_true (i8x16.eq (local.get $chunk) (i8x16.splat (i32.const 92))))
        (then (return (i32.const -1))))
      (local.set $quotes (i8x16.bitmask (i8x16.eq (local.get $chunk) (i8x16.splat (i32.const 34)))))
      (local.set $bits (i8x16.bitmask (v128.and
        (i8x16.eq (local.get $chunk) (local.get $a))
        (v128.and (i8x16.eq (v128.load offset=129 (local.get $p)) (local.get $b))
          (i8x16.eq (v128.load offset=128 (i32.add (local.get $p) (local.get $last))) (local.get $c))))))
      (block $done
        (loop $candidate
          (br_if $done (i32.eqz (local.get $bits)))
          (local.set $bit (i32.ctz (local.get $bits)))
          (local.set $bits (i32.and (local.get $bits) (i32.sub (local.get $bits) (i32.const 1))))
          (local.set $at (i32.add (local.get $p) (local.get $bit)))
          ;; Bit 0 anchors the start of a key, bit 1 anchors the end.
          (if (i32.and (local.get $boundary) (i32.const 1)) (then
            (br_if $candidate (i32.ne (i32.load8_u offset=127 (local.get $at)) (i32.const 34)))))
          (if (i32.and (local.get $boundary) (i32.const 2)) (then
            (br_if $candidate (i32.ne (i32.load8_u offset=128 (i32.add (local.get $at) (local.get $len))) (i32.const 34)))))
          (local.set $i (i32.const 2))
          (block $match
            (loop $verify
              (br_if $match (i32.ge_u (local.get $i) (local.get $last)))
              (br_if $candidate (i32.ne (i32.load8_u (local.get $i))
                (i32.load8_u offset=128 (i32.add (local.get $at) (local.get $i)))))
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (br $verify)))
          (local.set $id (i32.shr_u (i32.add (local.get $count)
            (i32.popcnt (i32.and (local.get $quotes)
              (i32.sub (i32.shl (i32.const 1) (local.get $bit)) (i32.const 1))))) (i32.const 1)))
          (local.set $addr (i32.add (local.get $out) (i32.shr_u (local.get $id) (i32.const 3))))
          (i32.store8 (local.get $addr) (i32.or (i32.load8_u (local.get $addr))
            (i32.shl (i32.const 1) (i32.and (local.get $id) (i32.const 7)))))
          (br $candidate)))
      (local.set $count (i32.add (local.get $count) (i32.popcnt (local.get $quotes))))
      (local.set $p (i32.add (local.get $p) (i32.const 16)))
      (br_if $next (i32.lt_u (local.get $p) (local.get $size))))
    (local.get $count))
  ;; Match one possible alignment of a decimal substring in packed digit
  ;; pairs. End nibbles may belong to the adjacent digit, so each byte has
  ;; a mask. Small patterns use one or two planes without an inner loop.
  (func (export "packed") (param $rows i32) (param $p i32) (param $len i32) (param $out i32)
    (local $row i32) (local $addr i32) (local $j i32) (local $at i32)
    (local $a v128) (local $b v128) (local $am v128) (local $bm v128) (local $hits v128)
    (local.set $a (v128.load8_splat (i32.const 0)))
    (local.set $am (v128.load8_splat (i32.const 32)))
    (local.set $b (v128.load8_splat (i32.const 1)))
    (local.set $bm (v128.load8_splat (i32.const 33)))
    (loop $next
      (local.set $at (i32.add (local.get $p) (local.get $row)))
      (local.set $hits (i8x16.eq (v128.and (v128.load offset=128 (local.get $at)) (local.get $am)) (local.get $a)))
      (if (i32.gt_u (local.get $len) (i32.const 1)) (then
        (local.set $at (i32.add (local.get $at) (local.get $rows)))
        (local.set $hits (v128.and (local.get $hits)
          (i8x16.eq (v128.and (v128.load offset=128 (local.get $at)) (local.get $bm)) (local.get $b))))
        (local.set $j (i32.const 2))
        (block $end
          (loop $more
            (br_if $end (i32.ge_u (local.get $j) (local.get $len)))
            (br_if $end (i32.eqz (v128.any_true (local.get $hits))))
            (local.set $at (i32.add (local.get $at) (local.get $rows)))
            (local.set $hits (v128.and (local.get $hits)
              (i8x16.eq (v128.and (v128.load offset=128 (local.get $at)) (v128.load8_splat offset=32 (local.get $j)))
                (v128.load8_splat (local.get $j)))))
            (local.set $j (i32.add (local.get $j) (i32.const 1)))
            (br $more)))))
      (local.set $addr (i32.add (local.get $out) (i32.shr_u (local.get $row) (i32.const 3))))
      (i32.store16 (local.get $addr) (i32.or (i32.load16_u (local.get $addr)) (i8x16.bitmask (local.get $hits))))
      (local.set $row (i32.add (local.get $row) (i32.const 16)))
      (br_if $next (i32.lt_u (local.get $row) (local.get $rows)))))
  ;; The disk format groups all first characters, all second characters, etc.
  ;; Compare 16 rows in the same plane at once. Stop at the first plane on
  ;; which none survive. Caller masks padding in the last partial group.
  (func (export "planes") (param $rows i32) (param $width i32) (param $len i32) (param $out i32)
    (local $row i32) (local $end i32) (local $start i32) (local $p i32) (local $i i32)
    (local $matches v128) (local $found v128)
    (local.set $end (i32.mul (i32.sub (local.get $width) (local.get $len)) (local.get $rows)))
    (loop $group
      (local.set $found (v128.const i32x4 0 0 0 0))
      (local.set $start (i32.const 0))
      (loop $position
        (local.set $p (i32.add (local.get $start) (local.get $row)))
        (local.set $matches (i8x16.eq (v128.load offset=128 (local.get $p)) (v128.load8_splat (i32.const 0))))
        (local.set $i (i32.const 1))
        (block $done
          (loop $compare
            (br_if $done (i32.ge_u (local.get $i) (local.get $len)))
            (br_if $done (i32.eqz (v128.any_true (local.get $matches))))
            (local.set $p (i32.add (local.get $p) (local.get $rows)))
            (local.set $matches (v128.and (local.get $matches)
              (i8x16.eq (v128.load offset=128 (local.get $p)) (v128.load8_splat (local.get $i)))))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $compare)))
        (local.set $found (v128.or (local.get $found) (local.get $matches)))
        (local.set $start (i32.add (local.get $start) (local.get $rows)))
        (br_if $position (i32.le_u (local.get $start) (local.get $end))))
      (i32.store16 (i32.add (local.get $out) (i32.shr_u (local.get $row) (i32.const 3)))
        (i8x16.bitmask (local.get $found)))
      (local.set $row (i32.add (local.get $row) (i32.const 16)))
      (br_if $group (i32.lt_u (local.get $row) (local.get $rows)))))
  (func (export "match") (param $size i32) (param $width i32) (param $len i32) (param $out i32)
    (local $p i32) (local $last i32) (local $mid i32) (local $bits i32)
    (local $a v128) (local $b v128) (local $c v128)
    (local $start i32) (local $i i32) (local $row i32) (local $addr i32)
    (local.set $last (i32.sub (local.get $len) (i32.const 1)))
    (local.set $mid (i32.shr_u (local.get $len) (i32.const 1)))
    (local.set $a (v128.load8_splat (i32.const 0)))
    (local.set $b (v128.load8_splat (local.get $mid)))
    (local.set $c (v128.load8_splat (local.get $last)))
    (loop $group
      ;; Reject 16 possible starts together. Check every surviving match,
      ;; including overlapping matches and those crossing a 16-byte boundary.
      (local.set $bits (i8x16.bitmask
        (v128.and
          (i8x16.eq (v128.load offset=128 (local.get $p)) (local.get $a))
          (v128.and
            (i8x16.eq (v128.load offset=128 (i32.add (local.get $p) (local.get $mid))) (local.get $b))
            (i8x16.eq (v128.load offset=128 (i32.add (local.get $p) (local.get $last))) (local.get $c))))))
      (block $next
        (loop $candidate
          (br_if $next (i32.eqz (local.get $bits)))
          (local.set $start (i32.add (local.get $p) (i32.ctz (local.get $bits))))
          (local.set $bits (i32.and (local.get $bits) (i32.sub (local.get $bits) (i32.const 1))))
          (if (i32.gt_u (local.get $len) (i32.const 3)) (then
            (local.set $i (i32.const 1))
            (loop $verify
              (br_if $candidate (i32.ne (i32.load8_u (local.get $i))
                (i32.load8_u offset=128 (i32.add (local.get $start) (local.get $i)))))
              (local.set $i (i32.add (local.get $i) (i32.const 1)))
              (br_if $verify (i32.lt_u (local.get $i) (local.get $last))))))
          (local.set $row (i32.div_u (local.get $start) (local.get $width)))
          (local.set $addr (i32.add (local.get $out) (i32.shr_u (local.get $row) (i32.const 3))))
          (i32.store8 (local.get $addr) (i32.or (i32.load8_u (local.get $addr))
            (i32.shl (i32.const 1) (i32.and (local.get $row) (i32.const 7)))))
          (br $candidate)))
      (local.set $p (i32.add (local.get $p) (i32.const 16)))
      (br_if $group (i32.lt_u (local.get $p) (local.get $size))))))
