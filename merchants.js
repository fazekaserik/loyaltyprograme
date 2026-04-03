// Merchant configuration
// Add your cafes here. The key is the merchant_id used in the QR code URL.
// Example QR URL: https://yourdomain.com/?merchant=cafe1

module.exports = {
  cafe1: {
    name: 'Coffee House',
    icon: 'coffee',
    color: '#6B3A2A',
    bgColor: '#FDF6F0',
    stampsNeeded: 10,
    reward: '1 Free Coffee',
    rewardIcon: '☕',
  },
  cafe2: {
    name: 'The Brew Lab',
    icon: 'coffee',
    color: '#2C5F2E',
    bgColor: '#F5FBF5',
    stampsNeeded: 8,
    reward: '1 Free Drink',
    rewardIcon: '🍵',
  },
  pizza1: {
    name: 'Pizzeria',
    icon: 'pizza',
    color: '#C0392B',
    bgColor: '#FDF2F2',
    stampsNeeded: 5,
    reward: '1 Free Slice',
    rewardIcon: '🍕',
  },
};
