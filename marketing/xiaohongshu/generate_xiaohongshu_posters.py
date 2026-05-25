from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter


ROOT = Path(__file__).resolve().parent
OUT1 = ROOT / "pimodel-cover-1.png"
OUT2 = ROOT / "pimodel-cover-2.png"
W, H = 1242, 1660
FONT_PATH = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"


def font(size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(FONT_PATH, size=size)


def rounded_box(draw, xy, radius, fill, outline=None, width=1):
    draw.rounded_rectangle(xy, radius=radius, fill=fill, outline=outline, width=width)


def glow_text(base, pos, text, font_obj, fill, glow_fill, glow_radius=12, anchor="la"):
    glow = Image.new("RGBA", base.size, (0, 0, 0, 0))
    g = ImageDraw.Draw(glow)
    g.text(pos, text, font=font_obj, fill=glow_fill, anchor=anchor)
    glow = glow.filter(ImageFilter.GaussianBlur(glow_radius))
    base.alpha_composite(glow)
    d = ImageDraw.Draw(base)
    d.text(pos, text, font=font_obj, fill=fill, anchor=anchor)


def text(draw, pos, content, size, fill, anchor="la"):
    draw.text(pos, content, font=font(size), fill=fill, anchor=anchor)


def multiline(draw, x, y, lines, size, fill, gap=14):
    y0 = y
    f = font(size)
    for line in lines:
        draw.text((x, y0), line, font=f, fill=fill)
        y0 += size + gap


def bg():
    img = Image.new("RGBA", (W, H), "#040712")
    px = img.load()
    for yy in range(H):
        for xx in range(W):
            t = (xx / W) * 0.45 + (yy / H) * 0.55
            r = int(4 + t * 4)
            g = int(7 + t * 18)
            b = int(18 + t * 30)
            px[xx, yy] = (r, g, b, 255)

    draw = ImageDraw.Draw(img)
    for x in range(0, W, 48):
        draw.line((x, 0, x, H), fill=(90, 240, 235, 18), width=1)
    for y in range(0, H, 48):
        draw.line((0, y, W, y), fill=(90, 240, 235, 18), width=1)

    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((820, 70, 1230, 480), fill=(26, 199, 227, 60))
    gd.ellipse((770, 1120, 1230, 1580), fill=(35, 246, 220, 56))
    gd.ellipse((-80, 1190, 500, 1770), fill=(23, 111, 186, 58))
    glow = glow.filter(ImageFilter.GaussianBlur(40))
    img.alpha_composite(glow)
    return img


def add_tag(draw, x, y, w, h, label):
    rounded_box(draw, (x, y, x + w, y + h), 22, (9, 18, 28, 240), (63, 246, 228, 190), 2)
    text(draw, (x + 16, y + h / 2 + 1), label, 24, "#ecfbff", anchor="lm")


def add_panel(base, x, y, w, h, title=None):
    panel = Image.new("RGBA", base.size, (0, 0, 0, 0))
    pd = ImageDraw.Draw(panel)
    rounded_box(pd, (x, y, x + w, y + h), 28, (11, 17, 32, 236), (58, 241, 224, 190), 2)
    rounded_box(pd, (x, y, x + w, y + 42), 28, (18, 29, 52, 240))
    pd.rectangle((x, y + 22, x + w, y + 42), fill=(18, 29, 52, 240))
    for i, c in enumerate(((57, 238, 220, 255), (82, 167, 255, 255), (255, 211, 107, 255))):
        pd.ellipse((x + 22 + i * 22, y + 14, x + 34 + i * 22, y + 26), fill=c)
    if title:
        pd.text((x + w / 2, y + 24), title, font=font(18), fill="#cfefff", anchor="mm")
    panel = panel.filter(ImageFilter.GaussianBlur(0.2))
    base.alpha_composite(panel)


def draw_cover_1():
    img = bg()
    draw = ImageDraw.Draw(img)

    add_tag(draw, 86, 82, 190, 58, "pimodel")
    draw.rounded_rectangle((68, 154, 76, 1374), radius=4, fill="#35f1df")

    glow_text(img, (88, 286), "一行命令", font(102), "#ffffff", (54, 241, 223, 80), 6)
    glow_text(img, (88, 408), "让 PI 接入", font(98), "#ffffff", (54, 241, 223, 70), 5)
    glow_text(img, (640, 408), "任意大模型", font(90), "#39f1de", (57, 241, 222, 160), 14)
    draw.rounded_rectangle((88, 432, 700, 438), radius=3, fill="#35f1df")

    multiline(draw, 90, 492, [
        "DeepSeek、Kimi、GLM、OpenAI 兼容接口都能用",
        "三步配置，不再手写 JSON"
    ], 34, "#d7edf4", gap=18)

    tag_y = [160, 254, 344, 434]
    labels = ["DeepSeek", "Kimi", "GLM", "OpenAI 兼容"]
    widths = [250, 170, 152, 220]
    xs = [848, 818, 816, 836]
    for x, y, w0, label in zip(xs, tag_y, widths, labels):
        add_tag(draw, x, y, w0, 72, label)
    for y in [196, 289, 379, 468]:
        draw.line((760, y, 812, y), fill="#35f1df", width=4)
        draw.arc((725, y - 32, 830, y + 32), 20, 85, fill="#35f1df", width=4)

    add_panel(img, 780, 766, 390, 330, "三步配置面板")
    draw = ImageDraw.Draw(img)
    text(draw, (808, 854), "Base URL", 20, "#93a9c2")
    text(draw, (948, 854), "https://api.deepseek.com", 21, "#f6fbff")
    text(draw, (808, 904), "API Key", 20, "#93a9c2")
    text(draw, (948, 904), "sk***************", 21, "#f6fbff")
    text(draw, (808, 954), "Model", 20, "#93a9c2")
    glow_text(img, (948, 954), "deepseek / kimi / glm", font(21), "#39f1de", (57, 241, 222, 110), 8)
    draw.rounded_rectangle((808, 996, 1142, 1012), radius=8, fill="#182742")
    draw.rounded_rectangle((808, 996, 1080, 1012), radius=8, fill="#35f1df")
    text(draw, (808, 1057), "30 秒完成导入", 24, "#dffcff")

    rounded_box(draw, (116, 1364, 336, 1422), 18, (10, 18, 30, 235), (57, 241, 222, 180), 2)
    text(draw, (226, 1398), "不用手写 JSON", 28, "#dffcff", anchor="mm")

    img.save(OUT1)


def step_card(base, x, y, num, title, desc):
    draw = ImageDraw.Draw(base)
    rounded_box(draw, (x, y, x + 1040, y + 150), 28, (11, 17, 32, 236), (58, 241, 224, 160), 2)
    draw.ellipse((x + 18, y + 37, x + 94, y + 113), fill="#0f2134", outline="#39f1de", width=2)
    text(draw, (x + 56, y + 76), str(num), 34, "#39f1de", anchor="mm")
    text(draw, (x + 118, y + 54), title, 40, "#ffffff")
    text(draw, (x + 118, y + 108), desc, 28, "#b9d6e2")


def draw_cover_2():
    img = bg()
    draw = ImageDraw.Draw(img)

    add_tag(draw, 78, 80, 132, 52, "pimodel")
    glow_text(img, (88, 258), "PI 配模", font(88), "#ffffff", (57, 241, 222, 70), 5)
    glow_text(img, (88, 392), "只要 3 步", font(88), "#ffffff", (57, 241, 222, 70), 5)
    glow_text(img, (716, 392), "就能用", font(78), "#39f1de", (57, 241, 222, 160), 12)
    draw.rounded_rectangle((88, 452, 792, 458), radius=3, fill="#35f1df")
    multiline(draw, 90, 502, [
        "输入 Base URL、API Key、选择模型",
        "DeepSeek、Kimi、GLM、OpenAI 兼容都能接"
    ], 32, "#d3eef4", gap=18)

    step_card(img, 88, 618, 1, "输入 Base URL", "例如 https://api.deepseek.com 或 https://api.langrouter.ai")
    step_card(img, 88, 798, 2, "输入 API Key", "直接粘贴即可，适合没有编程基础的同学")
    step_card(img, 88, 978, 3, "空格选择模型", "回车确认，重复配置也不会覆盖之前的模型")

    rounded_box(draw, (88, 1214, 608, 1288), 22, (9, 18, 30, 235), (57, 241, 222, 170), 2)
    text(draw, (348, 1250), "适合新手，也适合批量切换模型", 24, "#dffcff", anchor="mm")

    add_panel(img, 760, 1240, 390, 278)
    draw = ImageDraw.Draw(img)
    text(draw, (788, 1332), "npm install -g @seqyuan/pimodel", 18, "#93a9c2")
    text(draw, (788, 1370), "pimodel", 22, "#effbff")
    glow_text(img, (788, 1410), "Base URL  /  API Key  /  Models", font(18), "#34f1dd", (57, 241, 222, 90), 7)
    draw.rounded_rectangle((788, 1448, 1122, 1464), radius=8, fill="#15223a")
    draw.rounded_rectangle((788, 1448, 1088, 1464), radius=8, fill="#35f1df")
    text(draw, (788, 1490), "不再手写 JSON 配置", 22, "#dffcff")

    add_tag(draw, 88, 1532, 260, 58, "告别手写 models.json")
    add_tag(draw, 374, 1532, 250, 58, "支持多个平台同时用")

    img.save(OUT2)


if __name__ == "__main__":
    draw_cover_1()
    draw_cover_2()
