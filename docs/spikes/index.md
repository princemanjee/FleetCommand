---
title: Spikes
---

# Spikes

Each spike is a short experiment and what it proved.

{% assign items = site.pages | where_exp: "p", "p.dir == '/spikes/'" | where_exp: "p", "p.name != 'index.md'" | sort: "name" %}
<ul>
{% for p in items %}  <li><a href="{{ p.url | relative_url }}">{{ p.title | default: p.name | escape }}</a></li>
{% endfor %}</ul>
