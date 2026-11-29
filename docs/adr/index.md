---
title: Architecture decision records
---

# Architecture decision records

Each record gives a decision about how FleetCommand is built, the reasons and what it rules out.

{% assign items = site.pages | where_exp: "p", "p.dir == '/adr/'" | where_exp: "p", "p.name != 'index.md'" | sort: "name" %}
<ul>
{% for p in items %}  <li><a href="{{ p.url | relative_url }}">{{ p.title | default: p.name | escape }}</a></li>
{% endfor %}</ul>
