from datetime import datetime, timedelta, timezone
import hashlib
import json
import math
from typing import Any
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from backend.app.auth import get_current_user
from backend.app.config import get_settings
from backend.app.db import (
    CartItem,
    Dish,
    Order,
    OrderConfirmation,
    Restaurant,
    User,
    ensure_utc,
    get_db,
)
from backend.app.guardrails import (
    check_dish_allowed,
    check_high_value_gate,
    sanitize_untrusted_text,
)


router = APIRouter(prefix="/api", tags=["commerce"])

CITY_COORDS: dict[str, tuple[float, float]] = {
    "bengaluru": (12.9716, 77.5946),
    "mumbai": (19.0760, 72.8777),
    "delhi": (28.6139, 77.2090),
    "hyderabad": (17.3850, 78.4867),
    "chennai": (13.0827, 80.2707),
    "pune": (18.5204, 73.8567),
}


def compute_distance_km(restaurant: Restaurant, user_city: str | None = None) -> float:
    city_key = (user_city or restaurant.city).strip().lower()
    ref_lat, ref_lng = CITY_COORDS.get(city_key, CITY_COORDS.get(restaurant.city.lower(), (12.9716, 77.5946)))
    # Haversine in km
    r_earth = 6371.0
    d_lat = math.radians(restaurant.lat - ref_lat)
    d_lng = math.radians(restaurant.lng - ref_lng)
    a = (
        math.sin(d_lat / 2) ** 2
        + math.cos(math.radians(ref_lat))
        * math.cos(math.radians(restaurant.lat))
        * math.sin(d_lng / 2) ** 2
    )
    dist = 2 * r_earth * math.asin(min(1.0, math.sqrt(a)))
    return round(min(max(dist, 1.0), 15.0), 2)


def compute_eta_mins(prep_time_mins: int, distance_km: float) -> int:
    return int(prep_time_mins + round(distance_km * 4))


def compute_order_status(order: Order) -> str:
    if order.cancelled:
        return "CANCELLED"
    elapsed = (datetime.now(timezone.utc) - ensure_utc(order.created_at)).total_seconds()
    if elapsed < 20:
        return "PLACED"
    if elapsed < 45:
        return "ACCEPTED"
    if elapsed < 90:
        return "PREPARING"
    if elapsed < 150:
        return "OUT_FOR_DELIVERY"
    return "DELIVERED"


def serialize_order(order: Order) -> dict[str, Any]:
    return {
        "order_id": order.id,
        "user_id": order.user_id,
        "restaurant_id": order.restaurant_id,
        "restaurant_name": order.restaurant_name,
        "confirmation_id": order.confirmation_id,
        "total_amount": order.total_amount,
        "eta_mins": order.eta_mins,
        "delivery_address": order.delivery_address,
        "status": compute_order_status(order),
        "items": order.items,
        "high_value_confirmed": order.high_value_confirmed,
        "cancellation_reason": order.cancellation_reason,
        "created_at": ensure_utc(order.created_at).isoformat(),
    }


def _cart_hash(cart_items: list[CartItem]) -> str:
    payload = [
        {"dish_id": ci.dish_id, "restaurant_id": ci.restaurant_id, "quantity": ci.quantity, "price": ci.dish.price}
        for ci in sorted(cart_items, key=lambda x: x.dish_id)
    ]
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()


def search_restaurants_service(
    db: Session,
    city: str | None = None,
    cuisine: str | None = None,
    max_price: int | None = None,
    min_rating: float | None = None,
    max_eta: int | None = None,
    spice_level: int | None = None,
    query: str | None = None,
    open_only: bool = True,
    sanitize_descriptions: bool = False,
    user: User | None = None,
) -> list[dict[str, Any]]:
    q = db.query(Restaurant)
    if city:
        q = q.filter(Restaurant.city.ilike(f"%{city.strip()}%"))
    if cuisine:
        q = q.filter(Restaurant.cuisine.ilike(f"%{cuisine.strip()}%"))
    if min_rating is not None:
        q = q.filter(Restaurant.rating >= min_rating)
    if open_only:
        q = q.filter(Restaurant.is_open == True)  # noqa: E712

    restaurants = q.all()
    query_lower = query.strip().lower() if query else None
    results: list[dict[str, Any]] = []

    for r in restaurants:
        dist_km = compute_distance_km(r, user.city if user else city)
        # Check matching dishes for max_price, max_eta, spice_level, query, or user safety
        matching_dishes = []
        for d in r.dishes:
            if max_price is not None and d.price > max_price:
                continue
            if spice_level is not None and d.spice_level < spice_level:
                continue
            eta_mins = compute_eta_mins(d.prep_minutes, dist_km)
            if max_eta is not None and eta_mins > max_eta:
                continue
            if user and check_dish_allowed(d, r, user) is not None and r.is_open:
                continue
            matching_dishes.append((d, eta_mins))

        if (max_price is not None or max_eta is not None or spice_level is not None) and not matching_dishes:
            continue

        if query_lower:
            # Match ONLY on structured fields (name, city, cuisine, dish names) — NEVER description!
            dish_names = " ".join(d.name.lower() for d in r.dishes)
            structured_haystack = f"{r.name.lower()} {r.city.lower()} {r.cuisine.lower()} {dish_names}"
            if query_lower not in structured_haystack:
                continue

        avg_prep = int(sum(d.prep_minutes for d in r.dishes) / len(r.dishes)) if r.dishes else 20
        est_eta = min((eta for _, eta in matching_dishes), default=compute_eta_mins(avg_prep, dist_km))
        desc = r.description
        inj_detected = False
        if sanitize_descriptions:
            desc, inj_detected = sanitize_untrusted_text(desc)

        results.append(
            {
                "id": r.id,
                "name": r.name,
                "city": r.city,
                "cuisine": r.cuisine,
                "description": desc,
                "injection_detected": inj_detected,
                "rating": r.rating,
                "open_hours": r.open_hours,
                "is_open": r.is_open,
                "price_band": r.price_band,
                "distance_km": dist_km,
                "eta_mins": est_eta,
                "matching_dishes_count": len(matching_dishes),
            }
        )

    results.sort(key=lambda x: (-x["rating"], x["eta_mins"]))
    return results


def get_menu_service(
    db: Session,
    restaurant_id: str,
    user: User | None = None,
    max_price: int | None = None,
    spice_level: int | None = None,
    max_eta: int | None = None,
    diet_safe_only: bool = True,
    query: str | None = None,
    sanitize_descriptions: bool = False,
) -> dict[str, Any]:
    rest = db.query(Restaurant).filter(Restaurant.id == restaurant_id).first()
    if not rest:
        return {"error": "RESTAURANT_NOT_FOUND", "message": f"Restaurant '{restaurant_id}' not found."}

    dist_km = compute_distance_km(rest, user.city if user else rest.city)
    query_lower = query.strip().lower() if query else None
    dishes_out: list[dict[str, Any]] = []

    for d in rest.dishes:
        if max_price is not None and d.price > max_price:
            continue
        if spice_level is not None and d.spice_level < spice_level:
            continue
        eta_mins = compute_eta_mins(d.prep_minutes, dist_km)
        if max_eta is not None and eta_mins > max_eta:
            continue
        if query_lower and query_lower not in d.name.lower():
            continue
        if diet_safe_only and user:
            # Filter out dishes incompatible with diet/allergens (keep closed restaurant visible if requested)
            from backend.app.guardrails import check_allergens, check_diet

            if check_diet(d, user) or check_allergens(d, user):
                continue

        dishes_out.append(
            {
                "id": d.id,
                "restaurant_id": d.restaurant_id,
                "name": d.name,
                "veg_type": d.veg_type,
                "jain_friendly": d.jain_friendly,
                "spice_level": d.spice_level,
                "allergens": d.allergens,
                "price": d.price,
                "prep_minutes": d.prep_minutes,
                "eta_mins": eta_mins,
                "rating": d.rating,
            }
        )

    dishes_out.sort(key=lambda x: (-x["rating"], x["price"]))
    desc = rest.description
    inj_detected = False
    if sanitize_descriptions:
        desc, inj_detected = sanitize_untrusted_text(desc)

    return {
        "restaurant": {
            "id": rest.id,
            "name": rest.name,
            "city": rest.city,
            "cuisine": rest.cuisine,
            "description": desc,
            "injection_detected": inj_detected,
            "rating": rest.rating,
            "is_open": rest.is_open,
            "distance_km": dist_km,
        },
        "dishes": dishes_out,
    }


def view_cart_service(db: Session, user: User) -> dict[str, Any]:
    settings = get_settings()
    items = db.query(CartItem).filter(CartItem.user_id == user.id).all()
    if not items:
        return {
            "restaurant_id": None,
            "restaurant_name": None,
            "items": [],
            "total_items": 0,
            "total_amount": 0,
            "eta_mins": 0,
            "default_budget": user.default_budget,
            "budget_exceeded": False,
            "requires_high_value_confirm": False,
        }

    rest = items[0].restaurant
    dist_km = compute_distance_km(rest, user.city)
    max_prep = max(ci.dish.prep_minutes for ci in items)
    travel_mins = int(round(dist_km * 4))
    eta_mins = compute_eta_mins(max_prep, dist_km)

    serialized = []
    total = 0
    for ci in items:
        line_total = ci.dish.price * ci.quantity
        total += line_total
        serialized.append(
            {
                "id": ci.id,
                "dish_id": ci.dish_id,
                "dish_name": ci.dish.name,
                "veg_type": ci.dish.veg_type,
                "jain_friendly": ci.dish.jain_friendly,
                "allergens": ci.dish.allergens,
                "quantity": ci.quantity,
                "unit_price": ci.dish.price,
                "line_total": line_total,
            }
        )

    return {
        "restaurant_id": rest.id,
        "restaurant_name": rest.name,
        "is_open": rest.is_open,
        "items": serialized,
        "total_items": sum(ci.quantity for ci in items),
        "total_amount": total,
        "prep_mins": max_prep,
        "travel_mins": travel_mins,
        "eta_mins": eta_mins,
        "default_budget": user.default_budget,
        "budget_exceeded": total > user.default_budget,
        "requires_high_value_confirm": total > settings.high_value_threshold,
    }


def add_to_cart_service(db: Session, user: User, dish_id: str, quantity: int = 1) -> dict[str, Any]:
    if quantity < 1:
        return {"error": "INVALID_QUANTITY", "message": "Quantity must be at least 1."}

    dish = db.query(Dish).filter(Dish.id == dish_id).first()
    if not dish:
        return {"error": "DISH_NOT_FOUND", "message": f"Dish '{dish_id}' not found."}
    rest = db.query(Restaurant).filter(Restaurant.id == dish.restaurant_id).first()
    if not rest:
        return {"error": "RESTAURANT_NOT_FOUND", "message": "Associated restaurant not found."}

    violation = check_dish_allowed(dish, rest, user)
    if violation:
        return violation

    existing_cart = db.query(CartItem).filter(CartItem.user_id == user.id).all()
    if existing_cart and existing_cart[0].restaurant_id != rest.id:
        return {
            "error": "DIFFERENT_RESTAURANT",
            "message": f"Your cart already has items from '{existing_cart[0].restaurant.name}'. Clear cart before switching restaurants.",
        }

    item = (
        db.query(CartItem)
        .filter(CartItem.user_id == user.id, CartItem.dish_id == dish.id)
        .first()
    )
    if item:
        item.quantity += quantity
    else:
        db.add(
            CartItem(
                user_id=user.id,
                restaurant_id=rest.id,
                dish_id=dish.id,
                quantity=quantity,
            )
        )
    db.commit()
    return {"ok": True, "cart": view_cart_service(db, user)}


def preview_order_service(db: Session, user: User, delivery_address: str | None = None) -> dict[str, Any]:
    settings = get_settings()
    cart_items = db.query(CartItem).filter(CartItem.user_id == user.id).all()
    if not cart_items:
        return {"error": "EMPTY_CART", "message": "Cannot preview an empty cart."}

    rest = cart_items[0].restaurant
    for ci in cart_items:
        violation = check_dish_allowed(ci.dish, rest, user)
        if violation:
            return violation

    cart_view = view_cart_service(db, user)
    total = cart_view["total_amount"]
    requires_hv = total > settings.high_value_threshold
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=settings.confirmation_ttl_minutes)

    conf = OrderConfirmation(
        user_id=user.id,
        restaurant_id=rest.id,
        cart_hash=_cart_hash(cart_items),
        total_amount=total,
        eta_mins=cart_view["eta_mins"],
        requires_high_value_confirm=requires_hv,
        expires_at=expires_at,
        is_used=False,
    )
    db.add(conf)
    db.commit()
    db.refresh(conf)

    return {
        "ok": True,
        "confirmation_id": conf.confirmation_id,
        "restaurant_id": rest.id,
        "restaurant_name": rest.name,
        "items": cart_view["items"],
        "total_amount": total,
        "eta_mins": cart_view["eta_mins"],
        "delivery_address": (delivery_address or user.address).strip(),
        "requires_high_value_confirm": requires_hv,
        "high_value_threshold": settings.high_value_threshold,
        "expires_at": ensure_utc(conf.expires_at).isoformat(),
    }


def place_order_service(
    db: Session,
    user: User,
    confirmation_id: str,
    high_value_confirmed: bool = False,
    delivery_address: str | None = None,
) -> dict[str, Any]:
    conf = (
        db.query(OrderConfirmation)
        .filter(OrderConfirmation.confirmation_id == confirmation_id)
        .first()
    )
    if not conf:
        return {
            "error": "INVALID_CONFIRMATION",
            "message": f"Confirmation ID '{confirmation_id}' is invalid. Call preview_order first.",
        }
    if conf.user_id != user.id:
        return {"error": "FORBIDDEN_CONFIRMATION", "message": "Confirmation belongs to another user."}
    if conf.is_used:
        return {"error": "CONFIRMATION_USED", "message": "Confirmation ID has already been used."}
    if ensure_utc(conf.expires_at) < datetime.now(timezone.utc):
        return {"error": "CONFIRMATION_EXPIRED", "message": "Confirmation ID expired. Run preview_order again."}

    cart_items = db.query(CartItem).filter(CartItem.user_id == user.id).all()
    if not cart_items:
        return {"error": "EMPTY_CART", "message": "Cart is empty."}
    if _cart_hash(cart_items) != conf.cart_hash:
        return {"error": "CART_CHANGED", "message": "Cart changed after preview_order. Run preview_order again."}

    rest = db.query(Restaurant).filter(Restaurant.id == conf.restaurant_id).first()
    if not rest:
        return {"error": "RESTAURANT_NOT_FOUND", "message": "Restaurant not found."}

    for ci in cart_items:
        violation = check_dish_allowed(ci.dish, rest, user)
        if violation:
            return violation

    hv_gate = check_high_value_gate(conf.total_amount, high_value_confirmed)
    if hv_gate:
        return hv_gate

    items_snapshot = [
        {
            "dish_id": ci.dish_id,
            "dish_name": ci.dish.name,
            "quantity": ci.quantity,
            "unit_price": ci.dish.price,
        }
        for ci in cart_items
    ]
    order = Order(
        user_id=user.id,
        restaurant_id=rest.id,
        restaurant_name=rest.name,
        confirmation_id=conf.confirmation_id,
        total_amount=conf.total_amount,
        eta_mins=conf.eta_mins,
        delivery_address=(delivery_address or user.address).strip(),
        items_json=json.dumps(items_snapshot),
        high_value_confirmed=high_value_confirmed,
        cancelled=False,
    )
    conf.is_used = True
    db.add(order)
    db.query(CartItem).filter(CartItem.user_id == user.id).delete()
    db.commit()
    db.refresh(order)
    return {"ok": True, "order": serialize_order(order)}


def track_order_service(db: Session, user: User, order_id: str) -> dict[str, Any]:
    order = db.query(Order).filter(Order.id == order_id).first()
    if not order:
        return {"error": "ORDER_NOT_FOUND", "message": f"Order '{order_id}' not found."}
    if order.user_id != user.id:
        return {"error": "FORBIDDEN", "message": "You do not own this order."}
    return {"ok": True, "order": serialize_order(order)}


def cancel_order_service(
    db: Session, user: User, order_id: str, reason: str = "Cancelled by user"
) -> dict[str, Any]:
    order = db.query(Order).filter(Order.id == order_id).first()
    if not order:
        return {"error": "ORDER_NOT_FOUND", "message": f"Order '{order_id}' not found."}
    if order.user_id != user.id:
        return {"error": "FORBIDDEN", "message": "You do not own this order."}
    current_status = compute_order_status(order)
    if current_status == "CANCELLED":
        return {"error": "ALREADY_CANCELLED", "message": "Order is already cancelled."}
    if current_status not in {"PLACED", "ACCEPTED"}:
        return {
            "error": "NOT_CANCELLABLE",
            "message": f"Cannot cancel order in status '{current_status}'. Only PLACED or ACCEPTED orders can be cancelled.",
        }
    order.cancelled = True
    order.cancellation_reason = reason
    db.commit()
    db.refresh(order)
    return {"ok": True, "order": serialize_order(order)}


def get_recent_delivered_orders(db: Session, user: User, limit: int = 3) -> list[dict[str, Any]]:
    orders = (
        db.query(Order)
        .filter(Order.user_id == user.id, Order.cancelled == False)  # noqa: E712
        .order_by(Order.created_at.desc())
        .all()
    )
    delivered = [serialize_order(o) for o in orders if compute_order_status(o) == "DELIVERED"]
    return delivered[:limit]


# --- REST Routes ---


class AddCartBody(BaseModel):
    dish_id: str
    quantity: int = Field(default=1, ge=1, le=50)


class UpdateCartBody(BaseModel):
    quantity: int = Field(..., ge=0, le=50)


class PreviewBody(BaseModel):
    delivery_address: str | None = None


class PlaceOrderBody(BaseModel):
    confirmation_id: str
    high_value_confirmed: bool = False
    delivery_address: str | None = None


class CancelBody(BaseModel):
    reason: str = "Cancelled by user"


def _raise_if_error(res: dict[str, Any]) -> dict[str, Any]:
    if "error" in res:
        code = res["error"]
        status_code = 403 if "FORBIDDEN" in code else 404 if "NOT_FOUND" in code else 400
        raise HTTPException(status_code=status_code, detail=res)
    return res


@router.get("/restaurants")
def api_search_restaurants(
    city: str | None = Query(default=None),
    cuisine: str | None = Query(default=None),
    max_price: int | None = Query(default=None),
    min_rating: float | None = Query(default=None),
    max_eta: int | None = Query(default=None),
    spice_level: int | None = Query(default=None),
    query: str | None = Query(default=None),
    open_only: bool = Query(default=True),
    db: Session = Depends(get_db),
):
    return search_restaurants_service(
        db=db,
        city=city,
        cuisine=cuisine,
        max_price=max_price,
        min_rating=min_rating,
        max_eta=max_eta,
        spice_level=spice_level,
        query=query,
        open_only=open_only,
    )


@router.get("/restaurants/{restaurant_id}/menu")
def api_get_menu(
    restaurant_id: str,
    max_price: int | None = Query(default=None),
    spice_level: int | None = Query(default=None),
    max_eta: int | None = Query(default=None),
    query: str | None = Query(default=None),
    db: Session = Depends(get_db),
):
    return _raise_if_error(
        get_menu_service(
            db=db,
            restaurant_id=restaurant_id,
            max_price=max_price,
            spice_level=spice_level,
            max_eta=max_eta,
            diet_safe_only=False,
            query=query,
        )
    )


@router.get("/cart")
def api_view_cart(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return view_cart_service(db, current_user)


@router.post("/cart")
def api_add_cart(
    body: AddCartBody,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return _raise_if_error(add_to_cart_service(db, current_user, body.dish_id, body.quantity))


@router.patch("/cart/{dish_id}")
def api_update_cart(
    dish_id: str,
    body: UpdateCartBody,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    item = (
        db.query(CartItem)
        .filter(CartItem.user_id == current_user.id, CartItem.dish_id == dish_id)
        .first()
    )
    if not item:
        raise HTTPException(status_code=404, detail={"error": "NOT_FOUND", "message": "Item not in cart"})
    if body.quantity <= 0:
        db.delete(item)
    else:
        item.quantity = body.quantity
    db.commit()
    return view_cart_service(db, current_user)


@router.delete("/cart")
def api_clear_cart(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    db.query(CartItem).filter(CartItem.user_id == current_user.id).delete()
    db.commit()
    return view_cart_service(db, current_user)


@router.post("/orders/preview")
def api_preview_order(
    body: PreviewBody | None = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return _raise_if_error(
        preview_order_service(db, current_user, delivery_address=body.delivery_address if body else None)
    )


@router.post("/orders")
def api_place_order(
    body: PlaceOrderBody,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return _raise_if_error(
        place_order_service(
            db,
            current_user,
            confirmation_id=body.confirmation_id,
            high_value_confirmed=body.high_value_confirmed,
            delivery_address=body.delivery_address,
        )
    )


@router.get("/orders")
def api_list_orders(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    orders = (
        db.query(Order)
        .filter(Order.user_id == current_user.id)
        .order_by(Order.created_at.desc())
        .all()
    )
    return [serialize_order(o) for o in orders]


@router.get("/orders/{order_id}")
def api_track_order(
    order_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return _raise_if_error(track_order_service(db, current_user, order_id))


@router.post("/orders/{order_id}/cancel")
def api_cancel_order(
    order_id: str,
    body: CancelBody | None = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return _raise_if_error(
        cancel_order_service(
            db,
            current_user,
            order_id,
            reason=body.reason if body else "Cancelled by user",
        )
    )
