"""Catálogo de la tienda. Solo adornos: nada de lo que se vende cambia lo que la aplicación puede hacer."""
from typing import Dict, NamedTuple

KINDS = ("skin", "emblem", "frame")  # coinciden con las columnas de User


class Item(NamedTuple):
    kind: str
    name: str
    price: int


# El dibujo y los colores de cada uno están en la interfaz (core/cosmetics.ts y styles.scss), con el mismo id
CATALOG: Dict[str, Item] = {
    "skin-esmeralda": Item("skin", "Esmeralda", 80),
    "skin-oceano": Item("skin", "Océano", 80),
    "skin-turquesa": Item("skin", "Turquesa", 100),
    "skin-cerezo": Item("skin", "Cerezo", 120),
    "skin-cobre": Item("skin", "Cobre", 120),
    "skin-grafito": Item("skin", "Grafito", 160),
    "emblem-estrella": Item("emblem", "Estrella", 40),
    "emblem-luna": Item("emblem", "Luna", 40),
    "emblem-rayo": Item("emblem", "Rayo", 60),
    "emblem-llama": Item("emblem", "Llama", 80),
    "emblem-planeta": Item("emblem", "Planeta", 100),
    "emblem-diamante": Item("emblem", "Diamante", 150),
    "emblem-corona": Item("emblem", "Corona", 200),
    "frame-bronce": Item("frame", "Bronce", 50),
    "frame-plata": Item("frame", "Plata", 100),
    "frame-brasas": Item("frame", "Brasas", 150),
    "frame-oro": Item("frame", "Oro", 200),
    "frame-aurora": Item("frame", "Aurora", 300),
}
