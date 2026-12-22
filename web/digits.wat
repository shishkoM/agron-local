;; Fixed-width ASCII cells end in NUL. The first 128 bytes hold the
;; query, then the cells, zero padding for vector loads and a row bitmap.
(module
  (memory (export "memory") 1)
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
