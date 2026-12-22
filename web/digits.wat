;; Fixed-width ASCII cells end in NUL. The first 128 bytes hold the
;; query, then the cells, zero padding for vector loads and a row bitmap.
(module
  (memory (export "memory") 1)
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
