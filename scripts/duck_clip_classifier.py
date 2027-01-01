#!/usr/bin/env python3
import sys, json, base64, io, os, time
from PIL import Image
from transformers import CLIPProcessor, CLIPModel
import torch

t0 = time.time()
model_name = "openai/clip-vit-base-patch32"
processor = CLIPProcessor.from_pretrained(model_name)
model = CLIPModel.from_pretrained(model_name)
model.eval()
    def classify(data):
    positive = [
    "a photo of a duck","a close-up photo of a duck","a duck swimming in water","a duck standing on grass",
    "a duck bill and head","a waterfowl duck","a wood duck","a mandarin duck","a mallard duck","a teal duck",
    "a pintail duck","a ruddy duck","a whistling duck","a muscovy duck","a tufted duck","a ring-necked duck",
    "a duckling","a baby duck","a fluffy yellow duckling","a young duck","a brown duck","a white duck",
    "a black and white duck","a duck preening its feathers","a duck head profile"]
    negative = [
    "a goldfinch","a songbird","a sparrow","a small perching bird","an eagle","a vulture","a flamingo",
    "a goose","a swan","a parrot","a pigeon","a chicken","an owl","a heron","a seagull","an elephant",
    "a monkey","a cat","a tiger","a rhino","a bear","a fox","a giraffe","a panda","a leopard","a squirrel",
    "a whale","an orca","a dolphin"]
    with torch.no_grad():
        text = processor(text=positive + negative, return_tensors="pt", padding=True)
        text_features = model.text_projection(model.text_model(input_ids=text.input_ids, attention_mask=text.attention_mask).pooler_output)
        text_features = text_features / text_features.norm(dim=-1, keepdim=True)
        images = [Image.open(io.BytesIO(base64.b64decode(x))).convert("RGB") for x in data]
        inp = processor(images=images, return_tensors="pt")
        image_features = model.visual_projection(model.vision_model(pixel_values=inp.pixel_values).pooler_output)
        image_features = image_features / image_features.norm(dim=-1, keepdim=True)
        probs = (image_features @ text_features.T * 100).softmax(dim=1)
        out = []
        for i, row in enumerate(probs.tolist()):
            duck = sum(row[:len(positive)]) / len(positive)
            other = max(row[len(positive):])
            out.append({"index": i, "duckScore": duck, "maxOtherScore": other, "margin": duck-other})
    ranked = sorted(out, key=lambda x: x["margin"], reverse=True)
    selected = [x["index"] for x in ranked[:3]]
    gap = ranked[2]["margin"] - ranked[3]["margin"]
    return {"scores": out, "margins": [x["margin"] for x in ranked], "gap34": gap, "trusted": all(x["margin"] > .10 for x in ranked[:3]) and gap >= .15, "selectedIndices": selected, "elapsedMs": round((time.time()-t0)*1000)}

for line in sys.stdin:
    if not line.strip(): continue
    try: print(json.dumps(classify(json.loads(line))), flush=True)
    except Exception as exc: print(json.dumps({"error": str(exc)}), flush=True)
