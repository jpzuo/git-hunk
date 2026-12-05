use std::{
    cell::Cell,
    fs::File,
    io::{self, BufRead, BufReader, Cursor, Read, Seek, SeekFrom},
    path::Path,
    time::Instant,
};
struct Counted<'a> {
    file: File,
    bytes: &'a Cell<usize>,
}
impl Read for Counted<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.file.read(buf)?;
        self.bytes.set(self.bytes.get() + n);
        Ok(n)
    }
}
impl Seek for Counted<'_> {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        self.file.seek(pos)
    }
}
fn scan(path: &Path, reuse: bool) -> (usize, usize) {
    let bytes = Cell::new(0);
    let mut file = Counted {
        file: File::open(path).unwrap(),
        bytes: &bytes,
    };
    let mut sniff = [0u8; 8192];
    let n = file.read(&mut sniff).unwrap();
    let stream: Box<dyn Read + '_> = if reuse {
        Box::new(Cursor::new(&sniff[..n]).chain(file))
    } else {
        file.seek(SeekFrom::Start(0)).unwrap();
        Box::new(file)
    };
    let mut reader = BufReader::new(stream);
    let mut line = Vec::new();
    let mut hits = 0;
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line).unwrap() == 0 {
            break;
        }
        hits += line.windows(6).filter(|s| *s == b"needle").count();
    }
    (hits, bytes.get())
}
fn main() {
    let root = std::env::temp_dir().join(format!("git-hunk-prefix-bench-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    let paths: Vec<_> = (0..1024)
        .map(|i| {
            let path = root.join(format!("file-{i}.txt"));
            std::fs::write(&path, "needle\n".repeat(12)).unwrap();
            path
        })
        .collect();
    // Warm both paths, then alternate order to reduce order effects.
    for mode in [false, true] {
        for path in &paths {
            scan(path, mode);
        }
    }
    let mut times = [vec![], vec![]];
    for round in 0..6 {
        for mode in if round % 2 == 0 {
            [false, true]
        } else {
            [true, false]
        } {
            let start = Instant::now();
            let mut hits = 0;
            let mut bytes = 0;
            for path in &paths {
                let (h, b) = scan(path, mode);
                hits += h;
                bytes += b;
            }
            let ms = start.elapsed().as_secs_f64() * 1000.;
            assert_eq!(hits, 12288);
            assert_eq!(bytes, if mode { 86016 } else { 172032 });
            times[usize::from(mode)].push(ms);
            println!(
                "PREFIX_SAMPLE reuse={mode} files=1024 hits={hits} bytes_read={bytes} elapsed_ms={ms:.2}"
            );
        }
    }
    for (mode, samples) in times.iter_mut().enumerate() {
        samples.sort_by(f64::total_cmp);
        println!(
            "PREFIX_MEDIAN reuse={} elapsed_ms={:.2}",
            mode == 1,
            (samples[2] + samples[3]) / 2.
        );
    }
    std::fs::remove_dir_all(root).unwrap();
}
