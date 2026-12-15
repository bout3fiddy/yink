use crate::{
    axis::{Axis, Span},
    filter, Job, Result,
};

type Sum = [u64; 4];

fn add(sum: &mut Sum, pixel: Sum, weight: u64) {
    for c in 0..4 {
        sum[c] += pixel[c] * weight;
    }
}

fn row<const N: usize>(source: &[u8], across: &[Span], sums: &mut [Sum], weight: u64) {
    assert_eq!(source.len(), across.len() * N);
    assert!((1..=8192).contains(&weight));
    for (p, x) in source.as_chunks::<N>().0.iter().zip(across) {
        let a = if N == 4 { u64::from(p[3]) } else { 255 };
        let pixel = [
            u64::from(p[0]) * a,
            u64::from(p[1]) * a,
            u64::from(p[2]) * a,
            a,
        ];
        add(&mut sums[x.index], pixel, x.first * weight);
        if x.second > 0 {
            add(&mut sums[x.index + 1], pixel, x.second * weight);
        }
    }
}

fn finish(sums: &mut [Sum], area: u64, out: &mut Vec<[u8; 4]>) {
    assert!((1..=crate::PIXELS_MAX as u64).contains(&area));
    assert!(out.len() + sums.len() <= out.capacity());
    for sum in sums {
        let alpha = sum[3];
        let mut pixel = [0; 4];
        if let Some(opacity) = std::num::NonZeroU64::new(alpha) {
            for c in 0..3 {
                pixel[c] = ((sum[c] + alpha / 2) / opacity) as u8;
            }
            pixel[3] = ((alpha + area / 2) / area) as u8;
        }
        out.push(pixel);
        *sum = [0; 4];
    }
}

// One row of partial sums. A pixel straddling a boundary contributes to both sides.
// Sum of weights is width * height, hence each color sum <= 255^2 * 2^25 < 2^41.
pub fn average(job: &Job, raw: &mut [u8]) -> Result<Vec<[u8; 4]>> {
    assert_eq!(raw.len(), job.stride() * job.height);
    let across: Vec<_> = Axis::new(job.width, job.target).collect();
    let mut sums = vec![[0; 4]; job.target];
    let mut pixels = Vec::with_capacity(job.target * job.rows());
    let zero = vec![0; job.stride() - 1];
    let mut above: &[u8] = &zero;
    let down = Axis::new(job.height, job.rows());
    let add_row = if job.channels == 3 {
        row::<3>
    } else {
        row::<4>
    };
    for (bytes, y) in raw.chunks_exact_mut(job.stride()).zip(down) {
        let (kind, line) = bytes.split_at_mut(1);
        filter::decode(kind[0], line, above, job.channels)?;
        add_row(line, &across, &mut sums, y.first);
        if y.emit {
            finish(&mut sums, (job.width * job.height) as u64, &mut pixels);
        }
        if y.second > 0 {
            add_row(line, &across, &mut sums, y.second);
        }
        above = line;
    }
    assert_eq!(pixels.len(), job.target * job.rows());
    Ok(pixels)
}
