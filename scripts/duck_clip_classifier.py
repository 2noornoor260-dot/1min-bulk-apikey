#!/usr/bin/env python3
import sys, json, base64, io
from PIL import Image
from transformers import CLIPProcessor, CLIPModel
import torch

model_name = "openai/clip-vit-base-patch32"
processor = CLIPProcessor.from_pretrained(model_name)
model = CLIPModel.from_pretrained(model_name)
model.eval()
data = json.load(sys.stdin)
duck_prompts = [
    "a photo of a duck", "a close-up photo of a mallard duck",
    "a duck swimming in water", "a duck bill and head", "a waterfowl duck"
]
other_prompts = [
    "a songbird","a yellow goldfinch","a sparrow","a small perching bird","a goose","a swan",
    "a cormorant","a heron","a seagull","a loon","a grebe","a puffin","a parrot","a pigeon",
    "an eagle","an owl","a chicken","a turkey","a flamingo","a whale","an orca","a killer whale",
    "a dolphin","a seal","a tiger","a lion","a leopard","a rhinoceros","a rhino","a squirrel",
    "a chipmunk","a groundhog","a bear","a deer","a horse","a wolf","a fox","a rabbit",
    "a monkey","a turtle","a fish"
]
prompts = duck_prompts + other_prompts
out = []
with torch.no_grad():
    text = processor(text=prompts, return_tensors="pt", padding=True)
    text_features = model.text_projection(model.text_model(input_ids=text.input_ids, attention_mask=text.attention_mask).pooler_output)
    text_features = text_features / text_features.norm(dim=-1, keepdim=True)
    for i, item in enumerate(data):
        image = Image.open(io.BytesIO(base64.b64decode(item))).convert("RGB")
        inp = processor(images=image, return_tensors="pt")
        image_features = model.visual_projection(model.vision_model(pixel_values=inp.pixel_values).pooler_output)
        image_features = image_features / image_features.norm(dim=-1, keepdim=True)
        logits = (image_features @ text_features.T)[0] * 100
        probs = logits.softmax(dim=0).tolist()
        duck = sum(probs[:len(duck_prompts)]) / len(duck_prompts)
        other = max(probs[len(duck_prompts):])
        out.append({"index": i, "duckScore": duck, "maxOtherScore": other, "margin": duck-other})
ranked = sorted(out, key=lambda x: x["margin"], reverse=True)
selected = [x["index"] for x in ranked[:3]]
threshold = float(__import__("os").environ.get("DUCK_CLIP_MARGIN_THRESHOLD", "0.10"))
gap = ranked[2]["margin"] - ranked[3]["margin"]
trusted = all(x["margin"] > threshold for x in ranked[:3]) and gap >= 0.15
print(json.dumps({"scores": out, "margins": [x["margin"] for x in ranked], "gap34": gap, "trusted": trusted, "selectedIndices": selected}))
