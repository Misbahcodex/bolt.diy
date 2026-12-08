import re
from bs4 import BeautifulSoup

with open('docs/orix-architecture/codegent_source.html', 'r', encoding='utf-8') as f:
    html = f.read()

soup = BeautifulSoup(html, 'html.parser')

print("=== TITLE & META ===")
print("Title:", soup.title.string if soup.title else None)

print("\n=== NAV ===")
nav = soup.find('nav')
if nav:
    print(nav.get_text(separator=' | ', strip=True))

print("\n=== HEADINGS ===")
for h in soup.find_all(['h1', 'h2', 'h3', 'h4']):
    parent_section = h.find_parent(['section', 'div'])
    cls = h.get('class', [])
    print(f"{h.name} ({cls}): {h.get_text(strip=True)}")

print("\n=== SECTIONS & SUBTITLES ===")
sections = soup.find_all('section')
print(f"Total sections: {len(sections)}")
for i, s in enumerate(sections):
    sec_id = s.get('id', f'sec-{i}')
    sec_cls = s.get('class', [])
    text = s.get_text(separator=' \n ', strip=True)
    first_lines = "\n".join(text.splitlines()[:6])
    print(f"\n--- Section {i}: id={sec_id}, class={sec_cls} ---")
    print(first_lines)
