#!/usr/bin/env python3
"""QuerySwarm voiced demo: ElevenLabs TTS (key via Doppler helper, in-memory only)
+ PIL title/result cards + existing UI screenshots -> ffmpeg MP4."""
import json, subprocess, sys, urllib.request, os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEMO = os.path.join(ROOT, "demo"); os.makedirs(DEMO, exist_ok=True)
W, H = 1920, 1080
BG, FG, ACC, MUT = (11, 13, 18), (240, 244, 248), (255, 122, 26), (150, 160, 175)
def font(sz, bold=True):
    p = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
    return ImageFont.truetype(p, sz)

NARRATION = (
 "Slow SQL is easy to spot. The dangerous part is the A I rewrite that looks faster, "
 "but quietly changes the rows. QuerySwarm fixes that. Four open models on Fireworks race "
 "in parallel to rewrite the same slow query, over two hundred and fifty thousand rows, "
 "with nulls, duplicates and ties. Every rewrite is checked on a hidden seed the models "
 "never see. Only canonically identical rows can win. A faster query with wrong rows is "
 "rejected, in public. Across three live races today, eleven of twelve rewrites were correct, "
 "and the winners were forty four, one hundred and twenty five, and one hundred and six times faster, with the same rows. "
 "You get the timing bars, the explain plans before and after, and a receipt with a hash "
 "you can verify. A single model baseline is included, so the swarm has to earn its keep. "
 "My favorite feature about Fireworks Nexus is that ultra fast open models make verified "
 "parallel races economical. Slow S Q L in. Fast S Q L out. Same rows."
)

def doppler_get(name):
    out = subprocess.check_output(["python3", os.path.expanduser(
        "~/workspace/custom-connectors/custom.doppler/bin/doppler.py"),
        "get", name, "--project", "muse", "--config", "dev"], text=True)
    v = json.loads(out)["value"]
    return v["computed"] if isinstance(v, dict) else v

def tts():
    mp3 = os.path.join(DEMO, "narration.mp3")
    if os.path.exists(mp3) and os.path.getsize(mp3) > 10000:
        print("narration exists, reuse"); return mp3
    key, voice = doppler_get("ELEVENLABS_API_KEY"), doppler_get("ELEVENLABS_VOICE_ID")
    body = json.dumps({"text": NARRATION, "model_id": "eleven_multilingual_v2",
        "voice_settings": {"stability": 0.5, "similarity_boost": 0.75}}).encode()
    req = urllib.request.Request(
        f"https://api.elevenlabs.io/v1/text-to-speech/{voice}", data=body,
        headers={"xi-api-key": key, "Content-Type": "application/json", "Accept": "audio/mpeg"})
    with urllib.request.urlopen(req, timeout=120) as r:
        data = r.read()
    open(mp3, "wb").write(data); print("narration bytes", len(data)); return mp3

def card(name, title, lines, accent=ACC):
    im = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(im)
    d.rectangle([0, 0, 24, H], fill=accent)
    d.text((140, 300), title, font=font(110), fill=FG)
    y = 480
    for ln in lines:
        d.text((140, y), ln, font=font(52, False), fill=MUT); y += 86
    p = os.path.join(DEMO, name); im.save(p); return p

def shot(name, src):
    im = Image.open(os.path.join(ROOT, src)).convert("RGB")
    # crop top 16:9 region so UI fills the frame instead of floating small
    crop_h = int(im.width * 9 / 16)
    im = im.crop((0, 0, im.width, min(crop_h, im.height))).resize((W, H))
    p = os.path.join(DEMO, name); im.save(p); return p

def dur(p):
    return float(subprocess.check_output(["ffprobe","-v","error","-show_entries",
        "format=duration","-of","csv=p=0",p], text=True))

def main():
    mp3 = tts(); total = dur(mp3); print("narration seconds", round(total,1))
    slides = [
        card("s1.png", "QuerySwarm", ["Slow SQL in. Fast SQL out. Same rows."]),
        shot("s2.png", "ui2-desktop.png"),
        card("s3.png", "4 models race", ["GLM-5.3-Flash x2  -  DeepSeek-V4.1-Flash x2",
             "250,000 rows - NULLs, duplicates, ties", "Hidden seed the models never see"]),
        shot("s4.png", "ui-desktop-race.png"),
        card("s5.png", "125x faster", ["11 of 12 correct across 3 live races",
             "Identical rows or it cannot win", "EXPLAIN before/after + hashed receipt"]),
        card("s6.png", "Same rows.", ["queryswarm-app.azurewebsites.net",
             "github.com/pintu544/queryswarm"]),
    ]
    per = total / len(slides)
    lst = os.path.join(DEMO, "slides.txt")
    with open(lst, "w") as f:
        for s in slides: f.write(f"file '{s}'\nduration {per:.3f}\n")
        f.write(f"file '{slides[-1]}'\n")
    out = os.path.join(DEMO, "queryswarm-demo.mp4")
    subprocess.check_call(["ffmpeg","-y","-f","concat","-safe","0","-i",lst,"-i",mp3,
        "-vf","fps=30,format=yuv420p","-c:v","libx264","-preset","medium","-crf","20",
        "-c:a","aac","-b:a","160k","-shortest","-movflags","+faststart",out],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print("video", out, os.path.getsize(out), "seconds", round(dur(out),1))

if __name__ == "__main__":
    main()
