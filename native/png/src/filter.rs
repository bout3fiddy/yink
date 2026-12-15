use crate::{Error, Result};

fn paeth(left: u8, up: u8, corner: u8) -> u8 {
    let a = i16::from(up) - i16::from(corner);
    let b = i16::from(left) - i16::from(corner);
    let c = (a + b).abs();
    if a.abs() <= b.abs() && a.abs() <= c {
        left
    } else if b.abs() <= c {
        up
    } else {
        corner
    }
}

fn predictions(left: u8, up: u8, corner: u8) -> [u8; 5] {
    let avg = ((u16::from(left) + u16::from(up)) / 2) as u8;
    [0, left, up, avg, paeth(left, up, corner)]
}

pub fn decode(kind: u8, line: &mut [u8], above: &[u8], step: usize) -> Result<()> {
    assert_eq!(line.len(), above.len());
    assert!(matches!(step, 3 | 4));
    match kind {
        0 => (),
        1 => {
            for i in step..line.len() {
                line[i] = line[i].wrapping_add(line[i - step]);
            }
        }
        2 => {
            for (p, up) in line.iter_mut().zip(above) {
                *p = p.wrapping_add(*up);
            }
        }
        3 | 4 => {
            for i in 0..line.len() {
                let (left, corner) = if i < step {
                    (0, 0)
                } else {
                    (line[i - step], above[i - step])
                };
                let guess = predictions(left, above[i], corner)[kind as usize];
                line[i] = line[i].wrapping_add(guess);
            }
        }
        _ => return Err(Error::Invalid),
    }
    Ok(())
}

// The same signed-byte heuristic and tie order as the board. Opaque copies use RGB.
fn encode_row(line: &[u8], above: &[u8], step: usize, output: &mut [u8]) {
    assert_eq!(line.len(), above.len());
    assert_eq!(output.len(), line.len() + 1);
    // Repeated rows admit a zero-cost Up filter. All-zero rows prefer None on a tie.
    if line == above {
        output[0] = if line.iter().any(|&v| v != 0) { 2 } else { 0 };
        output[1..].fill(0);
        return;
    }
    let mut costs = [0u32; 5];
    let predict = |i: usize| {
        let (left, corner) = if i < step {
            (0, 0)
        } else {
            (line[i - step], above[i - step])
        };
        predictions(left, above[i], corner)
    };
    for (i, &v) in line.iter().enumerate() {
        let guesses = predict(i);
        for n in 0..5 {
            costs[n] += u32::from((v.wrapping_sub(guesses[n]) as i8).unsigned_abs());
        }
    }
    let mut kind = 0;
    for n in 1..5 {
        if costs[n] < costs[kind] {
            kind = n;
        }
    }
    output[0] = kind as u8;
    for (i, &v) in line.iter().enumerate() {
        output[i + 1] = v.wrapping_sub(predict(i)[kind]);
    }
}

pub fn encode(width: usize, pixels: &[[u8; 4]]) -> (u8, Vec<u8>) {
    assert!(width > 0);
    assert_eq!(pixels.len() % width, 0);
    let step = if pixels.iter().all(|p| p[3] == 255) {
        3
    } else {
        4
    };
    let stride = width * step;
    let mut output = vec![0; pixels.len() / width * (stride + 1)];
    let mut above = vec![0; stride];
    let mut line = vec![0; stride];
    for (src, dst) in pixels
        .chunks_exact(width)
        .zip(output.chunks_exact_mut(stride + 1))
    {
        for (pixel, dest) in src.iter().zip(line.chunks_exact_mut(step)) {
            dest.copy_from_slice(&pixel[..step]);
        }
        encode_row(&line, &above, step, dst);
        std::mem::swap(&mut above, &mut line);
    }
    (step as u8, output)
}
