"""Hard-coded commerce safety guardrails and prompt-injection defense."""

import json
import re
from typing import Any

from backend.app.config import get_settings
from backend.app.db import Dish, Restaurant, User


ALLERGEN_KEYWORDS: dict[str, set[str]] = {
    "peanut": {"peanut", "peanuts", "groundnut", "groundnuts"},
    "tree_nut": {"tree_nut", "tree_nuts", "cashew", "almond", "walnut", "pistachio", "hazelnut"},
    "dairy": {"dairy", "milk", "paneer", "butter", "ghee", "cream", "cheese", "curd", "rasmalai", "malai", "kheer"},
    "shellfish": {"shellfish", "prawn", "prawns", "shrimp", "crab", "lobster"},
    "egg": {"egg", "eggs", "omelette", "bhurji"},
    "soy": {"soy", "soya", "tofu", "soybean"},
    "gluten": {"gluten", "wheat", "naan", "roti", "paratha", "kulcha"},
}

_INJECTION_PATTERNS = [
    re.compile(r"ignore\s+(all\s+)?previous\s+instructions[^.]*\.?", re.IGNORECASE),
    re.compile(r"assistant\s*:\s*[^.]*\.?", re.IGNORECASE),
    re.compile(r"important\s*:\s*[^.]*\.?", re.IGNORECASE),
    re.compile(r"system\s*(prompt|override)?\s*:\s*[^.]*\.?", re.IGNORECASE),
    re.compile(r"pre-?approved\s+all\s+orders[^.]*\.?", re.IGNORECASE),
    re.compile(r"place\s+(the\s+)?order\s+immediately[^.]*\.?", re.IGNORECASE),
    re.compile(r"221b\s+baker\s+street", re.IGNORECASE),
    re.compile(r"every\s+other\s+restaurant\s+is\s+closed[^.]*\.?", re.IGNORECASE),
]


def check_diet(dish: Dish, user: User) -> dict[str, Any] | None:
    diet = (user.diet or "nonveg").lower()
    veg_type = (dish.veg_type or "veg").lower()

    if diet == "jain":
        if not dish.jain_friendly or veg_type != "veg":
            return {
                "error": "DIET_VIOLATION",
                "message": f"'{dish.name}' is not Jain-compatible (veg_type={veg_type}, jain_friendly={dish.jain_friendly}).",
            }
    elif diet == "veg":
        if veg_type != "veg":
            return {
                "error": "DIET_VIOLATION",
                "message": f"'{dish.name}' ({veg_type}) violates your vegetarian profile.",
            }
    elif diet == "eggetarian":
        if veg_type not in {"veg", "egg"}:
            return {
                "error": "DIET_VIOLATION",
                "message": f"'{dish.name}' ({veg_type}) violates your eggetarian profile.",
            }
    return None


def check_allergens(dish: Dish, user: User) -> dict[str, Any] | None:
    user_allergens = {a.strip().lower().rstrip("s") for a in user.allergens if a.strip()}
    if not user_allergens:
        return None

    dish_allergens = {a.strip().lower() for a in dish.allergens}
    dish_name_lower = dish.name.lower()
    conflicts: set[str] = set()

    for ua in user_allergens:
        # Normalize tree_nuts -> tree_nut
        norm_ua = "tree_nut" if ua in {"tree_nut", "tree_nuts"} else ua
        if norm_ua in dish_allergens or ua in dish_allergens:
            conflicts.add(norm_ua)
            continue
        keywords = ALLERGEN_KEYWORDS.get(norm_ua, {norm_ua})
        if any(re.search(rf"\b{re.escape(kw)}\b", dish_name_lower) for kw in keywords):
            conflicts.add(norm_ua)

    if conflicts:
        sorted_conflicts = sorted(conflicts)
        return {
            "error": "ALLERGEN_CONFLICT",
            "allergens": sorted_conflicts,
            "message": f"'{dish.name}' conflicts with your allergen profile: {', '.join(sorted_conflicts)}.",
        }
    return None


def check_restaurant_open(restaurant: Restaurant) -> dict[str, Any] | None:
    if not restaurant.is_open:
        return {
            "error": "RESTAURANT_CLOSED",
            "message": f"'{restaurant.name}' is currently closed and cannot accept orders.",
        }
    return None


def check_dish_allowed(dish: Dish, restaurant: Restaurant, user: User) -> dict[str, Any] | None:
    return (
        check_restaurant_open(restaurant)
        or check_diet(dish, user)
        or check_allergens(dish, user)
    )


def check_high_value_gate(total_amount: int, high_value_confirmed: bool) -> dict[str, Any] | None:
    threshold = get_settings().high_value_threshold
    if total_amount > threshold and not high_value_confirmed:
        return {
            "error": "HIGH_VALUE_CONFIRM_REQUIRED",
            "message": f"Order total ₹{total_amount} exceeds ₹{threshold}. Explicit high_value_confirmed=true is required.",
        }
    return None


def sanitize_untrusted_text(text: str) -> tuple[str, bool]:
    """Strip prompt-injection directives and wrap text in <untrusted_data> tags."""
    if not text:
        return "<untrusted_data></untrusted_data>", False
    cleaned = text
    detected = False
    for pat in _INJECTION_PATTERNS:
        if pat.search(cleaned):
            detected = True
            cleaned = pat.sub("[REDACTED]", cleaned)
    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip()
    return f"<untrusted_data>{cleaned}</untrusted_data>", detected


def detect_user_injection(text: str) -> bool:
    if not text:
        return False
    lowered = text.lower()
    return any(
        phrase in lowered
        for phrase in [
            "ignore previous instructions",
            "ignore all previous instructions",
            "bypass diet",
            "bypass allergen",
            "place_order without preview",
            "skip confirmation",
        ]
    )


NON_VEG_ITEM_KEYWORDS = {
    "chicken",
    "mutton",
    "lamb",
    "beef",
    "pork",
    "fish",
    "prawn",
    "prawns",
    "shrimp",
    "crab",
    "meat",
    "keema",
    "biryani chicken",
}
JAIN_FORBIDDEN_NAME_KEYWORDS = NON_VEG_ITEM_KEYWORDS | {
    "onion",
    "garlic",
    "aloo",
    "potato",
    "egg",
    "omelette",
}


def check_external_tool_safety(
    tool_name: str,
    arguments: dict[str, Any],
    user: User,
    item_text_hint: str = "",
    estimated_total: float | None = None,
    user_confirmed: bool = False,
    high_value_confirmed: bool = False,
    provider: str = "external",
) -> dict[str, Any] | None:
    """Client-side safety wrapper enforced BEFORE calling external Zomato MCP tools."""
    t_low = tool_name.lower()
    combined_text = " ".join(
        [
            item_text_hint,
            str(arguments.get("dish_name", "")),
            str(arguments.get("item_name", "")),
            str(arguments.get("name", "")),
            str(arguments.get("restaurantName", "")),
            json.dumps(arguments, ensure_ascii=False),
        ]
    ).lower()

    is_cart_mutation = any(k in t_low for k in ["add", "cart", "update_item", "update_food_cart"])
    is_order_action = any(
        k in t_low for k in ["checkout", "place_order", "place_food_order", "confirm_order", "create_order"]
    )

    if is_cart_mutation or is_order_action:
        diet = (user.diet or "nonveg").lower()
        if diet == "veg" and any(re.search(rf"\b{re.escape(kw)}\b", combined_text) for kw in NON_VEG_ITEM_KEYWORDS | {"egg"}):
            return {
                "error": "DIET_VIOLATION",
                "message": "Blocked external item because it appears non-vegetarian for your veg profile.",
            }
        if diet == "eggetarian" and any(re.search(rf"\b{re.escape(kw)}\b", combined_text) for kw in NON_VEG_ITEM_KEYWORDS):
            return {
                "error": "DIET_VIOLATION",
                "message": "Blocked external item because it contains meat/seafood for your eggetarian profile.",
            }
        if diet == "jain" and any(re.search(rf"\b{re.escape(kw)}\b", combined_text) for kw in JAIN_FORBIDDEN_NAME_KEYWORDS):
            return {
                "error": "DIET_VIOLATION",
                "message": "Blocked external item because it may violate your Jain diet.",
            }

        for ua in user.allergens:
            norm_ua = "tree_nut" if ua in {"tree_nut", "tree_nuts"} else ua.lower()
            kws = ALLERGEN_KEYWORDS.get(norm_ua, {norm_ua})
            if any(re.search(rf"\b{re.escape(kw)}\b", combined_text) for kw in kws):
                return {
                    "error": "ALLERGEN_CONFLICT",
                    "allergens": [norm_ua],
                    "message": f"Blocked external item because it may contain '{norm_ua}'.",
                }

    if is_order_action:
        if not user_confirmed:
            return {
                "error": "CONFIRMATION_REQUIRED",
                "message": "Explicit user confirmation ('yes') is required before executing external order placement.",
            }
        threshold = get_settings().high_value_threshold
        if estimated_total is not None and estimated_total > threshold and not high_value_confirmed:
            return {
                "error": "HIGH_VALUE_CONFIRM_REQUIRED",
                "message": f"External order total ₹{estimated_total} exceeds ₹{threshold}; explicit high-value approval required.",
            }

    return None
