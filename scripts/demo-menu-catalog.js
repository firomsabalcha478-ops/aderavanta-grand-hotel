const MENU_CATEGORIES = [
    'Ethiopian Breakfast',
    'Ethiopian Traditional Food',
    'Lunch & Dinner',
    'Fast Food',
    'Hot Drinks',
    'Fresh Juices',
    'Cold Drinks',
    'Special Drinks'
];

const DEMO_MENU_ITEMS = [
    {
        demoKey: 'demo-chechebsa',
        type: 'food',
        name: 'Chechebsa',
        category: 'Ethiopian Breakfast',
        description: 'Warm torn flatbread tossed with spiced butter and berbere, served with fresh honey on the side.',
        price: 180,
        image: '/menu-images/47a24ee7bb5729cb66cd379498b81ede.jpg'
    },
    {
        demoKey: 'demo-ful-medames',
        type: 'food',
        name: 'Ful Medames',
        category: 'Ethiopian Breakfast',
        description: 'Slow-cooked fava beans finished with tomato, green chilli, lemon, and a warm roll.',
        price: 160,
        image: '/menu-images/5b5b6eb7f266f7ff1a35e5bf42275a40.jpg'
    },
    {
        demoKey: 'demo-doro-wat',
        type: 'food',
        name: 'Doro Wat',
        category: 'Ethiopian Traditional Food',
        description: 'Tender chicken simmered in a rich berbere and onion sauce, served with injera and egg.',
        price: 420,
        image: '/menu-images/a53c83b705092f2ecaf2b4f044ea4e14.jpg'
    },
    {
        demoKey: 'demo-beyaynetu',
        type: 'food',
        name: 'Beyaynetu',
        category: 'Ethiopian Traditional Food',
        description: 'A colourful assortment of seasoned lentils and vegetables served on soft injera.',
        price: 360,
        image: '/menu-images/1f6dfe0bcf975498fecdfd9716addf09.jpg'
    },
    {
        demoKey: 'demo-siga-tibs',
        type: 'food',
        name: 'Siga Tibs',
        category: 'Lunch & Dinner',
        description: 'Sautéed beef cubes with onion, rosemary, and mild spice, served with seasonal sides.',
        price: 480,
        image: '/menu-images/eabe78f5cc8203e38e06e4568ba0e1c4.jpg'
    },
    {
        demoKey: 'demo-kitfo',
        type: 'food',
        name: 'Kitfo',
        category: 'Lunch & Dinner',
        description: 'Ethiopian-style minced beef seasoned with mitmita and clarified spiced butter.',
        price: 520,
        image: '/menu-images/a0561580111d2409ca69db3823448c22.jpg'
    },
    {
        demoKey: 'demo-chicken-sandwich',
        type: 'food',
        name: 'Grilled Chicken Sandwich',
        category: 'Fast Food',
        description: 'Grilled chicken, crisp lettuce, tomato, and house dressing in toasted bread.',
        price: 280,
        image: 'https://images.unsplash.com/photo-1528735602780-2552fd46c7af?auto=format&fit=crop&w=900&q=85'
    },
    {
        demoKey: 'demo-veggie-burger',
        type: 'food',
        name: 'Garden Vegetable Burger',
        category: 'Fast Food',
        description: 'A savoury vegetable patty with lettuce, tomato, and a tangy herb sauce.',
        price: 240,
        image: '/menu-images/dd67e48a142e148e229ebc71bcee3f9e.jpg'
    },
    {
        demoKey: 'demo-ethiopian-coffee',
        type: 'drink',
        name: 'Ethiopian Coffee',
        category: 'Hot Drinks',
        description: 'Freshly brewed Ethiopian coffee with a fragrant, gently roasted finish.',
        price: 80,
        image: 'https://images.unsplash.com/photo-1793214069001-0dcba9e33b44?auto=format&fit=crop&w=900&q=85'
    },
    {
        demoKey: 'demo-spiced-tea',
        type: 'drink',
        name: 'Spiced Black Tea',
        category: 'Hot Drinks',
        description: 'Black tea steeped with warming spices and served with milk or lemon.',
        price: 65,
        image: 'https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=900&q=85'
    },
    {
        demoKey: 'demo-mango-juice',
        type: 'drink',
        name: 'Fresh Mango Juice',
        category: 'Fresh Juices',
        description: 'Ripe mango blended to order for a naturally sweet, refreshing juice.',
        price: 120,
        image: 'https://images.unsplash.com/photo-1546173159-315724a31696?auto=format&fit=crop&w=900&q=85'
    },
    {
        demoKey: 'demo-avocado-smoothie',
        type: 'drink',
        name: 'Avocado Smoothie',
        category: 'Fresh Juices',
        description: 'Creamy avocado blended fresh with a touch of honey and chilled milk.',
        price: 140,
        image: 'https://images.unsplash.com/photo-1654084767590-a38c7f0f5bd3?auto=format&fit=crop&w=900&q=85'
    },
    {
        demoKey: 'demo-still-water',
        type: 'drink',
        name: 'Still Mineral Water',
        category: 'Cold Drinks',
        description: 'Chilled bottled mineral water served as a refreshing accompaniment.',
        price: 35,
        image: 'https://images.unsplash.com/photo-1548839140-29a749e1cf4d?auto=format&fit=crop&w=900&q=85'
    },
    {
        demoKey: 'demo-soft-drink',
        type: 'drink',
        name: 'Chilled Soft Drink',
        category: 'Cold Drinks',
        description: 'A cold, sparkling soft drink served over ice with a citrus wedge.',
        price: 55,
        image: 'https://images.unsplash.com/photo-1773188243488-702914547143?auto=format&fit=crop&w=900&h=600&crop=bottom&q=85'
    },
    {
        demoKey: 'demo-citrus-cooler',
        type: 'drink',
        name: 'House Citrus Cooler',
        category: 'Special Drinks',
        description: 'A bright blend of citrus, fresh mint, and sparkling water over ice.',
        price: 150,
        image: 'https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?auto=format&fit=crop&w=900&q=85'
    },
    {
        demoKey: 'demo-coffee-frappe',
        type: 'drink',
        name: 'Spiced Coffee Frappe',
        category: 'Special Drinks',
        description: 'Chilled coffee blended with milk and a gentle hint of cardamom.',
        price: 170,
        image: 'https://images.unsplash.com/photo-1461023058943-07fcbe16d735?auto=format&fit=crop&w=900&q=85'
    }
];

module.exports = { MENU_CATEGORIES, DEMO_MENU_ITEMS };
