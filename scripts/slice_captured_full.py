import os
from PIL import Image

full_path = r"C:\Users\hp\Desktop\editor\docs\orix-architecture\screenshots\orix-landing-desktop-full.png"
out_dir = r"C:\Users\hp\Desktop\editor\docs\orix-architecture\screenshots\landing-slices"
os.makedirs(out_dir, exist_ok=True)

img = Image.open(full_path)
w, h = img.size
print(f"Captured full page size: {w} x {h}")

# Slice into 5 manageable vertical sections
num_slices = 5
slice_h = h // num_slices

for i in range(num_slices):
    top = i * slice_h
    bottom = min(h, (i + 1) * slice_h)
    box = (0, top, w, bottom)
    sliced = img.crop(box)
    out_file = os.path.join(out_dir, f"section_{i+1}.png")
    sliced.save(out_file)
    print(f"Saved section_{i+1}.png (top: {top}, bottom: {bottom})")
