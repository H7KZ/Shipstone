"""Cuts the request schemas the tests check out of the official API specifications.

    python -I extract.py MODRINTH_OPENAPI_YAML HANGAR_API_DOCS_JSON

Modrinth: https://docs.modrinth.com/openapi.yaml   Hangar: https://hangar.papermc.io/v3/api-docs
CurseForge and GitHub publish no usable schema for these calls; their files here are written by hand.
"""
import json
import pathlib
import sys

import yaml


def resolve(document, node, depth=0):
    if isinstance(node, list):
        return [resolve(document, item, depth) for item in node]
    if not isinstance(node, dict):
        return node
    if "$ref" in node:
        if depth > 6:
            return {}
        target = document
        for part in node["$ref"].lstrip("#/").split("/"):
            target = target[part]
        return resolve(document, target, depth + 1)
    out = {key: resolve(document, value, depth) for key, value in node.items()
           if key not in ("description", "example", "examples", "writeOnly", "deprecated")}
    if "allOf" in out:
        merged = {"type": "object", "properties": {}, "required": []}
        for part in out.pop("allOf"):
            merged["properties"].update(part.get("properties", {}))
            merged["required"] += part.get("required", [])
        out = {**merged, **out}
    # "description" is also a property name, which the filter above must not eat.
    if "properties" in node:
        out["properties"] = {name: resolve(document, value, depth) for name, value in node["properties"].items()}
    return out


here = pathlib.Path(__file__).parent
modrinth = yaml.safe_load(open(sys.argv[1], encoding="utf-8"))
hangar = json.load(open(sys.argv[2], encoding="utf-8"))


def save(name, document, schema):
    node = resolve(document, document["components"]["schemas"][schema])
    (here / name).write_text(json.dumps(node, indent=1, sort_keys=True, default=str) + "\n", encoding="utf-8")


save("modrinth-create-version.json", modrinth, "CreatableVersion")
save("modrinth-edit-version.json", modrinth, "EditableVersion")
save("modrinth-edit-project.json", modrinth, "EditableProject")

# The published schema marks every dependency field required; the server takes name, required and platform and
# treats the rest as optional (PluginDependency.java: projectId only for Hangar projects, externalUrl nullable).
dependency = hangar["components"]["schemas"]["PluginDependency"]
dependency["required"] = [r for r in dependency.get("required", []) if r not in ("projectId", "externalUrl", "namespace")]
save("hangar-version-upload.json", hangar, "VersionUpload")
save("hangar-page.json", hangar, "StringContent")
