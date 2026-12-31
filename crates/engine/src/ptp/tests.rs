use super::*;
use crate::presets::ptp_text;
use std::collections::VecDeque;

const PACKET: usize = 512;

/// Cámara de mentira que habla por el cable, con las mismas reglas de final de bloque que una de verdad.
#[derive(Default)]
struct State {
    /// Número, carpeta que lo contiene, nombre y contenido; sin contenido es una carpeta.
    files: Vec<(u32, u32, &'static str, Option<Vec<u8>>)>,
    /// Bloques ya preparados para el ordenador, partidos como los partiría el USB.
    out: VecDeque<Vec<u8>>,
    /// Orden recibida que espera sus datos.
    waiting: Option<(u16, u32)>,
    got: Vec<u8>,
    ops: Vec<u16>,
    sessions: i32,
    no_parts: bool,
    /// La cabecera de los datos viaja sola en un paquete corto.
    split: bool,
    /// Contesta con el número de otra orden.
    confused: bool,
    /// Falla al llegar a esta orden.
    dies: Option<u16>,
    left_open: bool,
}
#[derive(Clone, Default)]
struct Fake(Arc<Mutex<State>>);
impl State {
    fn push(&mut self, kind: u16, code: u16, id: u32, body: &[u8]) {
        let h = head(kind, code, id, body.len()).unwrap();
        if self.split && kind == DATA {
            self.out.push_back(h.to_vec());
            self.out.push_back(body.to_vec());
        } else {
            self.out.push_back([&h[..], body].concat());
        }
        if self.out.back().unwrap().len().is_multiple_of(PACKET) {
            self.out.push_back(Vec::new());
        }
    }
    fn answer(&mut self, op: u16, id: u32, p: &[u32]) {
        self.ops.push(op);
        let list = |v: Vec<u32>| -> Vec<u8> {
            std::iter::once(v.len() as u32)
                .chain(v)
                .flat_map(u32::to_le_bytes)
                .collect()
        };
        let file = |h: u32| self.files.iter().find(|f| f.0 == h).cloned();
        let (code, data) = match op {
            OPEN if self.left_open => {
                self.left_open = false;
                self.sessions = 1;
                (ALREADY_OPEN, None)
            }
            OPEN => {
                assert_eq!((id, p), (0, &[1][..]));
                self.sessions += 1;
                (DONE, None)
            }
            CLOSE => {
                self.sessions -= 1;
                (DONE, None)
            }
            GET_INFO => {
                let known = [GET_INFO, OBJECT, if self.no_parts { 0x9999 } else { PART }];
                let mut d = vec![0; 8];
                d.extend(ptp_text("fujifilm.co.jp: 1.0;"));
                d.extend([0; 2]);
                d.extend((known.len() as u32).to_le_bytes());
                d.extend(known.iter().flat_map(|o| o.to_le_bytes()));
                (DONE, Some(d))
            }
            STORAGES => (DONE, Some(list(vec![0x1_0001, 0x2_0001]))),
            // La segunda ranura está vacía.
            HANDLES if p[0] == 0x2_0001 => (NO_CARD, None),
            HANDLES => {
                let of = |f: &&(u32, u32, &str, Option<Vec<u8>>)| f.1 == p[2];
                (
                    DONE,
                    Some(list(self.files.iter().filter(of).map(|f| f.0).collect())),
                )
            }
            OBJECT_INFO => match file(p[0]) {
                Some((_, _, name, body)) => {
                    let mut d = vec![0; 52];
                    let format = if body.is_none() { FOLDER } else { 0x3801 };
                    d[4..6].copy_from_slice(&format.to_le_bytes());
                    let size = body.map_or(0, |b| b.len() as u32);
                    d[8..12].copy_from_slice(&size.to_le_bytes());
                    d.extend(ptp_text(name));
                    d.extend(ptp_text("20261102T101500.0"));
                    d.extend([0; 2]);
                    (DONE, Some(d))
                }
                None => (0x2009, None),
            },
            OBJECT => (DONE, file(p[0]).and_then(|f| f.3)),
            PART => {
                let all = file(p[0]).and_then(|f| f.3).unwrap();
                let from = p[1] as usize;
                (
                    DONE,
                    Some(all[from..all.len().min(from + p[2] as usize)].to_vec()),
                )
            }
            _ => (0x2005, None),
        };
        let id = if self.confused { id + 7 } else { id };
        if let Some(d) = data {
            self.push(DATA, op, id, &d);
        }
        self.push(RESPONSE, code, id, &[]);
    }
}
impl Pipe for Fake {
    fn send(&mut self, h: &[u8], data: &[u8]) -> Result<()> {
        let mut s = lock(&self.0);
        assert!(s.out.is_empty(), "queda una respuesta sin leer");
        let (kind, op, id) = (
            u16_at(h, 4).unwrap(),
            u16_at(h, 6).unwrap(),
            u32_at(h, 8).unwrap(),
        );
        assert_eq!(u32_at(h, 0).unwrap() as usize, HEAD + data.len());
        if s.dies == Some(op) {
            return err("cable suelto");
        }
        if kind == DATA {
            assert_eq!(s.waiting.take(), Some((op, id)));
            s.got = data.to_vec();
            s.push(RESPONSE, DONE, id, &[]);
        } else if op == 0x1016 {
            s.waiting = Some((op, id));
        } else {
            let p: Vec<u32> = (0..data.len() / 4)
                .map(|i| u32_at(data, i * 4).unwrap())
                .collect();
            s.answer(op, id, &p);
        }
        Ok(())
    }
    fn receive(&mut self, most: usize) -> Result<Vec<u8>> {
        let room = most.next_multiple_of(PACKET);
        let mut s = lock(&self.0);
        let mut block = s.out.pop_front().unwrap();
        if block.len() > room {
            let rest = block.split_off(room);
            s.out.push_front(rest);
        }
        Ok(block)
    }
}
fn photo(n: usize) -> Vec<u8> {
    (0..n).map(|i| (i % 251) as u8).collect()
}
fn card() -> Fake {
    Fake(Arc::new(Mutex::new(State {
        files: vec![
            (1, ROOT, "DCIM", None),
            (2, 1, "100_FUJI", None),
            (3, 2, "DSCF1.RAF", Some(photo(2 * CHUNK + 300))),
            (4, 2, "DSCF1.JPG", Some(photo(1000))),
            // Con su cabecera ocupa paquetes justos: detrás va una marca de final.
            (5, 2, "DSCF2.JPG", Some(photo(4 * PACKET - HEAD))),
        ],
        ..State::default()
    })))
}
fn reader(f: &Fake) -> Reader {
    Reader::new(Wire::open(Box::new(f.clone())).unwrap()).unwrap()
}
fn all(r: &Reader, id: &str) -> Vec<u8> {
    let mut out = Vec::new();
    r.open(id).unwrap().read_to_end(&mut out).unwrap();
    out
}

#[test]
fn lists_every_card_and_copies_whole_files() {
    for (split, no_parts) in [(false, false), (true, false), (false, true), (true, true)] {
        let f = card();
        (lock(&f.0).split, lock(&f.0).no_parts) = (split, no_parts);
        let r = reader(&f);
        let mut n = 0;
        let list = r
            .objects(&mut || {
                n += 1;
                true
            })
            .unwrap();
        let names: Vec<_> = list
            .iter()
            .map(|o| (o.folder.as_str(), o.name.as_str(), o.size))
            .collect();
        assert_eq!(
            names,
            [
                ("100_FUJI", "DSCF1.RAF", 2 * CHUNK as u64 + 300),
                ("100_FUJI", "DSCF1.JPG", 1000),
                ("100_FUJI", "DSCF2.JPG", 4 * PACKET as u64 - 12),
            ]
        );
        assert_eq!(n, 3);
        assert_eq!(list[0].date.unwrap().to_string(), "2026-11-02 10:15:00");
        assert_eq!(all(&r, &list[0].id), photo(2 * CHUNK + 300));
        assert_eq!(all(&r, &list[1].id), photo(1000));
        assert_eq!(all(&r, &list[2].id), photo(4 * PACKET - HEAD));
        let start = r.start(&list[1].id, 4).unwrap();
        assert_eq!(start, (!no_parts).then(|| vec![0, 1, 2, 3]));
        drop(r);
        assert_eq!(lock(&f.0).sessions, 0, "la sesión se cierra");
    }
}
#[test]
fn asks_for_the_description_before_the_content() {
    let f = card();
    let r = reader(&f);
    assert_eq!(all(&r, "4"), photo(1000));
    assert_eq!(lock(&f.0).ops, [OPEN, GET_INFO, OBJECT_INFO, PART]);
    assert!(r.open("99").is_err(), "no existe");
    assert!(r.open("../x").is_err());
}
#[test]
fn leaving_a_photo_halfway_does_not_block_the_camera() {
    let f = card();
    let r = reader(&f);
    let mut some = [0; 10];
    r.open("3").unwrap().read_exact(&mut some).unwrap();
    assert_eq!(all(&r, "4"), photo(1000));
}
#[test]
fn only_reads() {
    let f = card();
    let r = reader(&f);
    for o in r.objects(&mut || true).unwrap() {
        all(&r, &o.id);
        r.start(&o.id, 100).unwrap();
    }
    drop(r);
    let safe = [
        GET_INFO,
        OPEN,
        CLOSE,
        STORAGES,
        HANDLES,
        OBJECT_INFO,
        OBJECT,
        PART,
    ];
    assert!(lock(&f.0).ops.iter().all(|o| safe.contains(o)));
}
#[test]
fn sends_data_and_hears_the_answer() {
    let f = card();
    let mut w = Wire::open(Box::new(f.clone())).unwrap();
    let raf = photo(3 * CHUNK);
    let (answer, back) = w.command(0x1016, &[0xD18C], Some(&raf)).unwrap();
    assert_eq!((answer, back.len()), (DONE, 0));
    assert_eq!(lock(&f.0).got, raf);
    assert_eq!(w.command(0x9999, &[], None).unwrap().0, 0x2005, "un no");
}
#[test]
fn takes_over_a_session_left_open() {
    let f = card();
    lock(&f.0).left_open = true;
    drop(reader(&f));
    assert_eq!(lock(&f.0).ops, [OPEN, CLOSE, OPEN, GET_INFO, CLOSE]);
}
#[test]
fn stops_talking_when_something_does_not_match() {
    let f = card();
    let mut w = Wire::open(Box::new(f.clone())).unwrap();
    lock(&f.0).confused = true;
    assert!(w.exchange(STORAGES, &[], None).is_err());
    let sent = lock(&f.0).ops.len();
    assert!(w.exchange(STORAGES, &[], None).is_err());
    drop(w);
    assert_eq!(lock(&f.0).ops.len(), sent, "ni siquiera se despide");
}
#[test]
fn a_loose_cable_is_an_error() {
    let f = card();
    let r = reader(&f);
    r.size("3").unwrap();
    lock(&f.0).dies = Some(PART);
    let mut out = Vec::new();
    assert!(r.open("3").unwrap().read_to_end(&mut out).is_err());
}
