import os
from PIL import Image

img_path = r"C:\Users\hp\.gemini\antigravity\brain\200cd03d-4d0a-4bd3-8b91-22c5d6982bff\.user_uploaded\media_1796049418903_f3c19946.webp"
out_dir = r"C:\Users\hp\Desktop\editor\docs\orix-architecture\reference-slices"
os.makedirs(out_dir, exist_ok=True)

img = Image.open(img_path)
w, h = img.size
print(f"Original image size: {w} x {h}")

# Slices of interest (proportional or fixed heights)
# Let's slice the image into ~8 overlapping sections to inspect high-resolution details
num_slices = 8
slice_h = h // num_slices
overlap = 100

for i in range(num_slices):
    top = max(0, i * slice_h - (overlap if i > 0 else 0))
    bottom = min(h, (i + 1) * slice_h + overlap)
    box = (0, top, w, bottom)
    sliced = img.crop(box)
    slice_path = os.path.join(out_dir, f"slice_{i+1}.png")
    sliced.save(slice_path)
    print(f"Saved slice {i+1} (top: {top}, bottom: {bottom}) -> {slice_path}")
