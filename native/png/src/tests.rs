use super::*;
use std::io::Cursor;

fn job(width: usize, height: usize, target: usize, channels: usize) -> Job {
    Job {
        width,
        height,
        target,
        channels,
        bytes: 1,
    }
}

#[test]
fn validate_before_allocation() {
    fn parse(line: &str) -> Result<Job> {
        Job::parse(line.split_whitespace().map(str::to_string))
    }
    for line in [
        "",
        "bad",
        "2 1 4 1",
        "3 0 3 2 1",
        "3 1 5 2 1",
        "3 1 3 0 1",
        "2 1 4 2 1",
        "1 1 3 2 1",
        "2 2 4 1 0",
        "8193 1 3 1 1",
        "3 8193 3 1 1",
        "8192 4097 4 2048 1",
        "2 1 3 1 8388609",
        "2 1 3 1 1 1",
        "18446744073709551615 18446744073709551615 4 1 1",
    ] {
        assert!(parse(line).is_err(), "{line}");
    }
    let full = parse("8192 4096 4 4096 8388608").unwrap();
    assert_eq!(full.width * full.height, PIXELS_MAX);
    assert_eq!(full.bytes, BYTES_MAX);
    assert_eq!(full.rows(), 2048);
    assert_eq!(parse("2 1 3 1 1").unwrap().rows(), 1);
}

#[test]
fn exact_framing_and_output_failure() {
    let data = [1, 2, 3];
    assert!(read_exact(&data[..], 2).is_err());
    assert!(read_exact(&data[..], 4).is_err());
    assert_eq!(read_exact(&data[..], 3).unwrap(), data);
    let mut output = Vec::new();
    respond(&mut output, 3, &data).unwrap();
    for end in 0..output.len() {
        let mut short = vec![0; end];
        assert!(respond(Cursor::new(&mut short[..]), 3, &data).is_err());
    }
    let body = &output[13..];
    assert!(inflate(body, 2).is_err());
    assert!(inflate(body, 4).is_err());
    assert_eq!(inflate(body, 3).unwrap(), data);
    for end in 0..body.len() {
        assert!(inflate(&body[..end], 3).is_err());
    }
}

// Independent area oracle. Intersect the input and output rectangles explicitly
// rather than tracking partial rows. Includes ties, transparent and opaque pixels.
fn expected(job: &Job, raw: &[u8], x: usize, y: usize) -> [u8; 4] {
    fn overlap(old: usize, new: usize, from: usize, to: usize) -> usize {
        ((old + 1) * to)
            .min((new + 1) * from)
            .saturating_sub((old * to).max(new * from))
    }
    let mut sums = [0; 4];
    for (j, row) in raw.chunks_exact(job.stride()).enumerate() {
        let dy = overlap(j, y, job.height, job.rows());
        for (i, p) in row[1..].chunks_exact(job.channels).enumerate() {
            let dx = overlap(i, x, job.width, job.target);
            let alpha = usize::from(*p.get(3).unwrap_or(&255)) * dx * dy;
            sums[3] += alpha;
            for c in 0..3 {
                sums[c] += usize::from(p[c]) * alpha;
            }
        }
    }
    let mut out = [0; 4];
    for c in 0..4 {
        let divisor = if c == 3 {
            job.width * job.height
        } else {
            sums[3].max(1)
        };
        out[c] = (sums[c] as f64 / divisor as f64).round() as u8;
    }
    out
}

#[test]
fn all_small_rectangles_match_area_oracle() {
    let mut seed = 59u32;
    for width in 2..=11 {
        for height in 1..=11 {
            for target in 1..width {
                for channels in [3, 4] {
                    let job = job(width, height, target, channels);
                    let mut raw = vec![0; job.stride() * height];
                    for line in raw.chunks_exact_mut(job.stride()) {
                        for v in &mut line[1..] {
                            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                            *v = [0, 0, 255, (seed >> 24) as u8][(seed >> 16) as usize % 4];
                        }
                    }
                    let actual = scale::average(&job, &mut raw).unwrap();
                    for (at, p) in actual.iter().enumerate() {
                        assert_eq!(*p, expected(&job, &raw, at % target, at / target));
                    }
                }
            }
        }
    }
}

#[test]
fn every_invalid_filter_is_refused() {
    for kind in 5..=255 {
        let mut raw = [0; 7];
        raw[0] = kind;
        assert!(scale::average(&job(2, 1, 1, 3), &mut raw).is_err());
    }
}
