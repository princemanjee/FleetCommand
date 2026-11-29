---
title: Agent docs
---

# Agent docs

How agents working on FleetCommand find issues, use triage labels and read the domain docs.

{% assign items = site.pages | where_exp: "p", "p.dir == '/agents/'" | where_exp: "p", "p.name != 'index.md'" | sort: "name" %}
<ul>
{% for p in items %}  <li><a href="{{ p.url | relative_url }}">{{ p.title | default: p.name | escape }}</a></li>
{% endfor %}</ul>
