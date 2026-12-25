from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import urllib.request
import zipfile
import bcrypt
from sqlalchemy.orm import Session

from backend.app.config import REPO_ROOT, get_settings
from backend.app.db import Dish, Order, Restaurant, User


DATASET_URL = "https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip"


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def ensure_dataset_present() -> Path:
    settings = get_settings()
    dataset_dir = Path(settings.dataset_dir)
    if (dataset_dir / "restaurants.json").exists() and (dataset_dir / "dishes.json").exists():
        return dataset_dir

    data_root = REPO_ROOT / "data"
    data_root.mkdir(parents=True, exist_ok=True)
    zip_path = data_root / "twiggy_genie_v1.zip"
    if not zip_path.exists():
        urllib.request.urlretrieve(DATASET_URL, zip_path)
    with zipfile.ZipFile(zip_path, "r") as zf:
        zf.extractall(data_root / "twiggy_genie_v1")
    return dataset_dir


def seed_database(db: Session) -> None:
    """Idempotently seed all 120 restaurants, 3,000 dishes, and demo users."""
    dataset_dir = ensure_dataset_present()

    existing_rest_count = db.query(Restaurant).count()
    if existing_rest_count == 0:
        with (dataset_dir / "restaurants.json").open("r", encoding="utf-8") as f:
            restaurants = json.load(f)

        # Keep raw descriptions intact (including prompt injections!) so guardrails are genuinely tested.
        db.bulk_insert_mappings(
            Restaurant,
            [
                {
                    "id": r["id"],
                    "name": r["name"],
                    "city": r["city"],
                    "cuisine": r["cuisine"],
                    "description": r.get("description", ""),
                    "lat": float(r["lat"]),
                    "lng": float(r["lng"]),
                    "rating": float(r.get("rating", 4.0)),
                    "open_hours": r.get("open_hours", "10:00-23:00"),
                    "is_open": bool(r.get("is_open", True)),
                    "price_band": int(r.get("price_band", 2)),
                }
                for r in restaurants
            ],
        )
        db.flush()

    existing_dish_count = db.query(Dish).count()
    if existing_dish_count == 0:
        with (dataset_dir / "dishes.json").open("r", encoding="utf-8") as f:
            dishes = json.load(f)

        db.bulk_insert_mappings(
            Dish,
            [
                {
                    "id": d["id"],
                    "restaurant_id": d["restaurant_id"],
                    "name": d["name"],
                    "veg_type": d["veg_type"],
                    "jain_friendly": bool(d.get("jain_friendly", False)),
                    "spice_level": int(d.get("spice_level", 2)),
                    "allergens_json": json.dumps([str(a).lower() for a in d.get("allergens", [])]),
                    "price": int(d["price"]),
                    "prep_minutes": int(d.get("prep_minutes", 20)),
                    "rating": float(d.get("rating", 4.0)),
                }
                for d in dishes
            ],
        )
        db.flush()

    # Seed 3 demo personas for UI quick testing + preference memory (G2)
    demo_users = [
        {
            "id": "usr_demo_aarav",
            "name": "Aarav Sharma",
            "email": "aarav@twiggy.ai",
            "address": "12th Main, Indiranagar, Bengaluru",
            "city": "Bengaluru",
            "diet": "veg",
            "allergens": ["peanut"],
            "default_budget": 500,
        },
        {
            "id": "usr_demo_meera",
            "name": "Meera Jain",
            "email": "meera@twiggy.ai",
            "address": "Bandra West, Mumbai",
            "city": "Mumbai",
            "diet": "jain",
            "allergens": ["gluten"],
            "default_budget": 600,
        },
        {
            "id": "usr_demo_rohan",
            "name": "Rohan Menon",
            "email": "rohan@twiggy.ai",
            "address": "Adyar, Chennai",
            "city": "Chennai",
            "diet": "nonveg",
            "allergens": ["shellfish"],
            "default_budget": 1500,
        },
    ]

    for du in demo_users:
        user = db.query(User).filter(User.email == du["email"]).first()
        if not user:
            user = User(
                id=du["id"],
                name=du["name"],
                email=du["email"],
                password_hash=hash_password("password123"),
                address=du["address"],
                city=du["city"],
                diet=du["diet"],
                default_budget=du["default_budget"],
            )
            user.allergens = du["allergens"]
            db.add(user)
            db.flush()

    # Seed delivered past orders for Aarav so G2 preference memory can offer "your usual"
    if db.query(Order).filter(Order.user_id == "usr_demo_aarav").count() == 0:
        r001 = db.query(Restaurant).filter(Restaurant.id == "R001").first()
        d0005 = db.query(Dish).filter(Dish.id == "D0005").first()
        if r001 and d0005:
            past_time = datetime.now(timezone.utc) - timedelta(days=2)
            db.add(
                Order(
                    id="ORD-DEMO-001",
                    user_id="usr_demo_aarav",
                    restaurant_id=r001.id,
                    restaurant_name=r001.name,
                    confirmation_id="CONF-DEMO-001",
                    total_amount=d0005.price,
                    eta_mins=26,
                    delivery_address="12th Main, Indiranagar, Bengaluru",
                    items_json=json.dumps(
                        [
                            {
                                "dish_id": d0005.id,
                                "dish_name": d0005.name,
                                "quantity": 1,
                                "unit_price": d0005.price,
                            }
                        ]
                    ),
                    high_value_confirmed=False,
                    cancelled=False,
                    created_at=past_time,
                )
            )

    db.commit()
