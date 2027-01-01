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
duck_prompts = ["a photo of a duck", "a white duck", "a mallard duck"]
other_prompts = ["a lion","a giraffe","a camel","an elephant","a monkey","a tiger","a gorilla","a vulture","a dog","a horse"]
prompts = duck_prompts + other_prompts
out = []
with torch.no_grad():
    text = processor(text=prompts, return_tensors="pt", padding=True)
    text_features = model.get_text_features(**text)
    text_features = text_features / text_features.norm(dim=-1, keepdim=True)
    for i, item in enumerate(data):
        image = Image.open(io.BytesIO(base64.b64decode(item))).convert("RGB")
        inp = processor(images=image, return_tensors="pt")
        image_features = model.get_image_features(**inp)
        image_features = image_features / image_features.norm(dim=-1, keepdim=True)
        logits = (image_features @ text_features.T)[0] * 100
        probs = logits.softmax(dim=0).tolist()
        duck = max(probs[:3])
        other = max(probs[3:])
        out.append({"index": i, "duckScore": duck, "otherScore": other, "margin": duck-other, "containsDuck": duck > other})
print(json.dumps({"scores": out, "selectedIndices": [x["index"] for x in out if x["containsDuck"]]}))
