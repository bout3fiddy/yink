// One child per copy. The board owns the PNG container and color chunks. Only the
// checked RGB/RGBA dimensions and compressed scanlines cross this boundary.
mod axis;
mod filter;
mod scale;

use flate2::{Compress, Compression, Decompress, FlushCompress, FlushDecompress, Status};
use std::io::{self, Read, Write};
use std::process::ExitCode;

const EDGE_MAX: usize = 8192;
const PIXELS_MAX: usize = 32 * 1024 * 1024;
const BYTES_MAX: usize = 8 * 1024 * 1024;

#[derive(Debug)]
enum Error {
    Invalid,
    Capacity,
    Io,
}

type Result<T> = std::result::Result<T, Error>;

struct Job {
    width: usize,
    height: usize,
    channels: usize,
    target: usize,
    bytes: usize,
}

impl Job {
    fn parse(args: impl Iterator<Item = String>) -> Result<Self> {
        let mut numbers = args.map(|s| s.parse::<usize>().ok());
        let [Some(width), Some(height), Some(channels), Some(target), Some(bytes)] =
            std::array::from_fn(|_| numbers.next().flatten())
        else {
            return Err(Error::Invalid);
        };
        if numbers.next().is_some() || !matches!(channels, 3 | 4) || !(1..width).contains(&target) {
            return Err(Error::Invalid);
        }
        if width > EDGE_MAX || !(1..=EDGE_MAX).contains(&height) || width * height > PIXELS_MAX {
            return Err(Error::Capacity);
        }
        if !(1..=BYTES_MAX).contains(&bytes) {
            return Err(Error::Capacity);
        }
        Ok(Self {
            width,
            height,
            channels,
            target,
            bytes,
        })
    }

    fn rows(&self) -> usize {
        let rows = ((self.height * self.target + self.width / 2) / self.width).max(1);
        assert!(rows <= self.height);
        rows
    }

    fn stride(&self) -> usize {
        self.width * self.channels + 1
    }
}

fn read_exact(mut input: impl Read, len: usize) -> Result<Vec<u8>> {
    assert!((1..=BYTES_MAX).contains(&len));
    let mut data = vec![0; len];
    input.read_exact(&mut data).map_err(|_| Error::Io)?;
    if input.read(&mut [0]).map_err(|_| Error::Io)? != 0 {
        return Err(Error::Invalid);
    }
    Ok(data)
}

fn inflate(data: &[u8], len: usize) -> Result<Vec<u8>> {
    assert!(len <= 4 * PIXELS_MAX + EDGE_MAX);
    // One sentinel byte differentiates an exact fit from extra decompressed data.
    let mut raw = vec![0; len + 1];
    let mut decoder = Decompress::new(true);
    let status = decoder
        .decompress(data, &mut raw, FlushDecompress::Finish)
        .map_err(|_| Error::Invalid)?;
    if status != Status::StreamEnd || decoder.total_out() != len as u64 {
        return Err(Error::Invalid);
    }
    raw.truncate(len);
    Ok(raw)
}

fn respond(mut output: impl Write, channels: u8, raw: &[u8]) -> Result<()> {
    assert!(matches!(channels, 3 | 4));
    let mut data = vec![0; BYTES_MAX];
    let mut encoder = Compress::new(Compression::default(), true);
    let status = encoder
        .compress(raw, &mut data, FlushCompress::Finish)
        .map_err(|_| Error::Invalid)?;
    if status != Status::StreamEnd {
        return Err(Error::Capacity);
    }
    data.truncate(encoder.total_out() as usize);
    // YPG1, channel count, body size and CRC32 of channels followed by body.
    // Both integers are unsigned big endian. A short write never reports success.
    let mut sum = crc32fast::Hasher::new();
    sum.update(&[channels]);
    sum.update(&data);
    output.write_all(b"YPG1").map_err(|_| Error::Io)?;
    output.write_all(&[channels]).map_err(|_| Error::Io)?;
    output
        .write_all(&(data.len() as u32).to_be_bytes())
        .map_err(|_| Error::Io)?;
    output
        .write_all(&sum.finalize().to_be_bytes())
        .map_err(|_| Error::Io)?;
    output.write_all(&data).map_err(|_| Error::Io)?;
    output.flush().map_err(|_| Error::Io)
}

fn run() -> Result<()> {
    let job = Job::parse(std::env::args().skip(1))?;
    let data = read_exact(io::stdin().lock(), job.bytes)?;
    let mut raw = inflate(&data, job.stride() * job.height)?;
    drop(data);
    let pixels = scale::average(&job, &mut raw)?;
    drop(raw);
    let (channels, filtered) = filter::encode(job.target, &pixels);
    drop(pixels);
    respond(io::stdout().lock(), channels, &filtered)
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::FAILURE,
    }
}

#[cfg(test)]
mod tests;
