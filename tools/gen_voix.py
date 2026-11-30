#!/usr/bin/env python3
"""Génère le sprite vocal (voix.wav + voix.json) avec Piper (voix masculine fr_FR-tom-medium).
Usage : python3 tools/gen_voix.py /chemin/fr_FR-tom-medium.onnx
"""
import json, subprocess, sys, os, tempfile, wave, struct, array, math

MODEL = sys.argv[1]
OUT = os.path.join(os.path.dirname(__file__), '..', 'audio')
SR = 16000
GAP = int(0.15 * SR)
LENTEUR = "1.0"    # >1 : diction plus lente
HAUTEUR = 1.0      # <1 : voix plus grave (0.80 ≈ -4 demi-tons) ; 1 = inchangée

NUM = ["zéro","une","deux","trois","quatre","cinq","six","sept","huit","neuf","dix","onze","douze",
       "treize","quatorze","quinze","seize","dix-sept","dix-huit","dix-neuf"]
DIZ = {20:"vingt",30:"trente",40:"quarante",50:"cinquante"}
def nombre(n):  # forme féminine (heure/minute/seconde sont féminins)
    if n < 20: return NUM[n]
    d, u = divmod(n, 10)
    base = DIZ[d*10]
    if u == 0: return base
    if u == 1: return base + " et une"
    return base + "-" + NUM[u]

clips = {
    "echauffement": "Échauffement.",
    "course": "Course.",
    "recuperation": "Récupération.",
    "recup_series": "Récupération entre séries.",
    "recup_finale": "Récupération finale.",
    "fin": "Fin de la séance. Bravo !",
    "heure": "heure", "heures": "heures",
    "minute": "minute", "minutes": "minutes",
    "seconde": "seconde", "secondes": "secondes",
}
for n in range(1, 60):
    clips[f"n{n}"] = nombre(n)
SERIE_NUM = ["", "un","deux","trois","quatre","cinq","six","sept","huit","neuf","dix","onze","douze",
             "treize","quatorze","quinze","seize","dix-sept","dix-huit","dix-neuf","vingt"]
for n in range(1, 21):
    clips[f"serie{n}"] = f"Série {SERIE_NUM[n]}."

def rogner(chemin, seuil_db=30, marge=0.04):
    """Coupe ce qui précède/suit la parole (silence et bruits parasites du modèle) :
    garde de la première à la dernière trame à moins de `seuil_db` dB du maximum."""
    with wave.open(chemin) as w:
        p = w.getparams(); a = array.array('h', w.readframes(w.getnframes()))
    sr = p.framerate; N = sr // 100
    rms = [math.sqrt(sum(x * x for x in a[i:i + N]) / N) + 1e-9 for i in range(0, len(a) - N, N)]
    lim = max(rms) * 10 ** (-seuil_db / 20)
    actifs = [i for i, r in enumerate(rms) if r >= lim]
    # ignore un bruit isolé en fin : coupe au premier trou de plus de 0,35 s après la parole
    fin = actifs[0]
    for i in actifs[1:]:
        if i - fin > 35: break
        fin = i
    d = max(0, actifs[0] * N - int(marge * sr)); f = min(len(a), (fin + 1) * N + int(marge * sr))
    seg = a[d:f]
    nf = int(0.02 * sr)
    for k in range(min(nf, len(seg))):
        seg[len(seg) - 1 - k] = int(seg[len(seg) - 1 - k] * k / nf)
    with wave.open(chemin, 'wb') as w:
        w.setparams(p); w.writeframes(seg.tobytes())

tmp = tempfile.mkdtemp()
data = bytearray(); index = {}
for key, text in clips.items():
    raw = os.path.join(tmp, key + "_raw.wav"); out = os.path.join(tmp, key + ".wav")
    subprocess.run(["piper", "-m", MODEL, "-f", raw, "--length_scale", LENTEUR], input=text.encode(),
                   check=True, capture_output=True)
    rogner(raw)
    # rognage des silences, compression, normalisation forte, 16 kHz mono 16 bits
    af = ((f"rubberband=pitch={HAUTEUR}:formant=preserved," if HAUTEUR != 1.0 else "") +
          "silenceremove=start_periods=1:start_threshold=-45dB,areverse,"
          "silenceremove=start_periods=1:start_threshold=-45dB,areverse,"
          "highpass=f=150,acompressor=threshold=-20dB:ratio=6:attack=2:release=60:makeup=6,"
          "alimiter=limit=0.95:level=false,loudnorm=I=-12:TP=-0.5:LRA=7")
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", raw, "-af", af, "-ar", str(SR), "-ac", "1",
                    "-sample_fmt", "s16", out], check=True)
    with wave.open(out) as w:
        frames = w.readframes(w.getnframes())
    start = len(data) // 2
    data += frames
    index[key] = [start, len(frames) // 2]
    data += b"\x00\x00" * GAP

os.makedirs(OUT, exist_ok=True)
with wave.open(os.path.join(OUT, "voix.wav"), "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(bytes(data))
json.dump({"sampleRate": SR, "clips": index}, open(os.path.join(OUT, "voix.json"), "w"), separators=(",", ":"))
print(len(index), "clips,", round(len(data)/2/SR, 1), "s")
