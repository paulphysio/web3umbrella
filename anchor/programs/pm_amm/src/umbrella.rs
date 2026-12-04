//! Umbrella: crash-protection markets settled by Pyth.
//!
//! An `Umbrella` account turns a pm-AMM market into a price-threshold market:
//! "Does <asset> close BELOW <strike> at end_ts?"  YES = the crash happened.
//!
//! `create_umbrella` attaches the threshold to a fresh market and hands the
//! market's resolve authority to the Umbrella PDA, so no human can resolve it.
//! `settle` is permissionless: anyone passes a verified Pyth `PriceUpdateV2`
//! account whose publish time falls in [end_ts, end_ts + SETTLE_WINDOW_SECS],
//! and the program resolves the market from that price.
//!
//! In practice that account is Pyth's sponsored push feed for the asset
//! (PDA of the push-oracle program `pythWSnsw...` with seeds [shard 0 u16le, feed_id]),
//! which Pyth keeps updated on-chain. No Hermes API key is needed.

use anchor_lang::prelude::*;

use crate::accrual;
use crate::errors::PmAmmError;
use crate::state::{Market, Side};

/// Pyth Solana Receiver program (same address on devnet and mainnet).
pub const PYTH_RECEIVER_ID: Pubkey = pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");

/// sha256("account:PriceUpdateV2")[..8]
const PRICE_UPDATE_V2_DISCRIMINATOR: [u8; 8] = [34, 241, 35, 99, 157, 126, 244, 205];

/// The settlement price must be published within this many seconds after expiry.
/// Pyth's sponsored devnet feeds update every ~30s for SOL but only on a slow
/// heartbeat for smaller assets (JUP), so the window is generous; the keeper
/// settles on the first update published after expiry.
pub const SETTLE_WINDOW_SECS: i64 = 3600;

// ============================================================================
// State — PDA seeds: [b"umbrella", market.key()]
// ============================================================================

#[account]
pub struct Umbrella {
    pub market: Pubkey,
    pub creator: Pubkey,
    /// Pyth price feed id (e.g. SOL/USD).
    pub feed_id: [u8; 32],
    /// Strike price as `strike_price * 10^strike_expo` (e.g. 15_000_000_000, -8 = $150).
    pub strike_price: i64,
    pub strike_expo: i32,
    /// Reference price the threshold was derived from (display only), same expo.
    pub reference_price: i64,
    /// Drop threshold in basis points (1500 = -15%), display only.
    pub drop_bps: u16,
    /// Settlement result.
    pub settled: bool,
    pub settle_price: i64,
    pub settle_expo: i32,
    pub settle_publish_time: i64,
    pub bump: u8,
}

impl Umbrella {
    pub const SEED: &'static [u8] = b"umbrella";
    pub const LEN: usize = 8 + 32 + 32 + 32 + 8 + 4 + 8 + 2 + 1 + 8 + 4 + 8 + 1 + 32;
}

#[event]
pub struct UmbrellaSettled {
    pub market: Pubkey,
    pub price: i64,
    pub expo: i32,
    pub publish_time: i64,
    pub crashed: bool,
}

// ============================================================================
// Pyth PriceUpdateV2 parsing (manual, avoids an SDK/Anchor version clash)
// ============================================================================

pub struct PythPrice {
    pub feed_id: [u8; 32],
    pub price: i64,
    pub conf: u64,
    pub exponent: i32,
    pub publish_time: i64,
}

/// Parse a `PriceUpdateV2` account. Only fully verified updates are accepted.
pub fn parse_price_update(data: &[u8]) -> Result<PythPrice> {
    require!(data.len() >= 8 + 32 + 1, PmAmmError::InvalidPriceUpdate);
    require!(
        data[..8] == PRICE_UPDATE_V2_DISCRIMINATOR,
        PmAmmError::InvalidPriceUpdate
    );
    let mut o = 8 + 32; // discriminator + write_authority
    // VerificationLevel: 0 = Partial { num_signatures: u8 }, 1 = Full
    require!(data[o] == 1, PmAmmError::PriceNotFullyVerified);
    o += 1;
    require!(data.len() >= o + 32 + 8 + 8 + 4 + 8, PmAmmError::InvalidPriceUpdate);

    let mut feed_id = [0u8; 32];
    feed_id.copy_from_slice(&data[o..o + 32]);
    o += 32;
    let price = i64::from_le_bytes(data[o..o + 8].try_into().unwrap());
    o += 8;
    let conf = u64::from_le_bytes(data[o..o + 8].try_into().unwrap());
    o += 8;
    let exponent = i32::from_le_bytes(data[o..o + 4].try_into().unwrap());
    o += 4;
    let publish_time = i64::from_le_bytes(data[o..o + 8].try_into().unwrap());

    Ok(PythPrice {
        feed_id,
        price,
        conf,
        exponent,
        publish_time,
    })
}

/// True when `price * 10^price_expo < strike * 10^strike_expo`.
pub fn is_below(price: i64, price_expo: i32, strike: i64, strike_expo: i32) -> Result<bool> {
    let (mut a, mut b) = (price as i128, strike as i128);
    let diff = price_expo - strike_expo;
    let scale = |v: i128, d: i32| -> Result<i128> {
        let p = 10i128
            .checked_pow(d.unsigned_abs())
            .ok_or(PmAmmError::MathOverflow)?;
        v.checked_mul(p).ok_or_else(|| PmAmmError::MathOverflow.into())
    };
    if diff > 0 {
        a = scale(a, diff)?;
    } else if diff < 0 {
        b = scale(b, -diff)?;
    }
    Ok(a < b)
}

// ============================================================================
// create_umbrella
// ============================================================================

#[derive(Accounts)]
pub struct CreateUmbrella<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,

    #[account(
        mut,
        constraint = market.authority == creator.key() @ PmAmmError::Unauthorized,
        constraint = !market.resolved @ PmAmmError::MarketAlreadyResolved,
    )]
    pub market: Box<Account<'info, Market>>,

    #[account(
        init,
        payer = creator,
        space = Umbrella::LEN,
        seeds = [Umbrella::SEED, market.key().as_ref()],
        bump,
    )]
    pub umbrella: Box<Account<'info, Umbrella>>,

    pub system_program: Program<'info, System>,
}

pub fn create_umbrella_handler(
    ctx: Context<CreateUmbrella>,
    feed_id: [u8; 32],
    strike_price: i64,
    strike_expo: i32,
    reference_price: i64,
    drop_bps: u16,
) -> Result<()> {
    require!(strike_price > 0, PmAmmError::InvalidPrice);
    require!(drop_bps > 0 && drop_bps < 10_000, PmAmmError::InvalidPrice);

    let market_key = ctx.accounts.market.key();
    let u = &mut ctx.accounts.umbrella;
    u.market = market_key;
    u.creator = ctx.accounts.creator.key();
    u.feed_id = feed_id;
    u.strike_price = strike_price;
    u.strike_expo = strike_expo;
    u.reference_price = reference_price;
    u.drop_bps = drop_bps;
    u.settled = false;
    u.settle_price = 0;
    u.settle_expo = 0;
    u.settle_publish_time = 0;
    u.bump = ctx.bumps.umbrella;

    // Hand resolution to the Umbrella PDA: only `settle` can resolve from now on.
    ctx.accounts.market.authority = u.key();

    msg!(
        "Umbrella created for market {}: strike={}e{}",
        ctx.accounts.market.market_id,
        strike_price,
        strike_expo
    );
    Ok(())
}

// ============================================================================
// settle (permissionless)
// ============================================================================

#[derive(Accounts)]
pub struct Settle<'info> {
    pub payer: Signer<'info>,

    #[account(
        mut,
        constraint = market.authority == umbrella.key() @ PmAmmError::Unauthorized,
    )]
    pub market: Box<Account<'info, Market>>,

    #[account(
        mut,
        seeds = [Umbrella::SEED, market.key().as_ref()],
        bump = umbrella.bump,
        has_one = market,
    )]
    pub umbrella: Box<Account<'info, Umbrella>>,

    /// CHECK: Owner is verified to be the Pyth receiver; contents parsed manually.
    #[account(owner = PYTH_RECEIVER_ID @ PmAmmError::InvalidPriceUpdate)]
    pub price_update: UncheckedAccount<'info>,
}

pub fn settle_handler(ctx: Context<Settle>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let market = &mut ctx.accounts.market;
    let umbrella = &mut ctx.accounts.umbrella;

    require!(!market.resolved, PmAmmError::MarketAlreadyResolved);
    require!(now >= market.end_ts, PmAmmError::MarketNotExpired);

    let data = ctx.accounts.price_update.try_borrow_data()?;
    let p = parse_price_update(&data)?;
    drop(data);

    require!(p.feed_id == umbrella.feed_id, PmAmmError::WrongPriceFeed);
    require!(
        p.publish_time >= market.end_ts && p.publish_time <= market.end_ts + SETTLE_WINDOW_SECS,
        PmAmmError::PriceOutsideSettleWindow
    );

    let crashed = is_below(p.price, p.exponent, umbrella.strike_price, umbrella.strike_expo)?;
    let side = if crashed { Side::Yes } else { Side::No };

    accrual::accrue_first(market, now)?;
    market.resolved = true;
    market.set_winning_side(side);

    umbrella.settled = true;
    umbrella.settle_price = p.price;
    umbrella.settle_expo = p.exponent;
    umbrella.settle_publish_time = p.publish_time;

    emit!(UmbrellaSettled {
        market: market.key(),
        price: p.price,
        expo: p.exponent,
        publish_time: p.publish_time,
        crashed,
    });
    msg!(
        "Umbrella settled market {}: price={}e{} conf={} crashed={}",
        market.market_id,
        p.price,
        p.exponent,
        p.conf,
        crashed
    );
    Ok(())
}

// ============================================================================
// Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_update(level: u8, feed: [u8; 32], price: i64, expo: i32, t: i64) -> Vec<u8> {
        let mut v = Vec::new();
        v.extend_from_slice(&PRICE_UPDATE_V2_DISCRIMINATOR);
        v.extend_from_slice(&[7u8; 32]);
        v.push(level);
        if level == 0 {
            v.push(3);
        }
        v.extend_from_slice(&feed);
        v.extend_from_slice(&price.to_le_bytes());
        v.extend_from_slice(&42u64.to_le_bytes());
        v.extend_from_slice(&expo.to_le_bytes());
        v.extend_from_slice(&t.to_le_bytes());
        v.extend_from_slice(&(t - 1).to_le_bytes());
        v.extend_from_slice(&price.to_le_bytes());
        v.extend_from_slice(&1u64.to_le_bytes());
        v.extend_from_slice(&123u64.to_le_bytes());
        v
    }

    #[test]
    fn parses_full_update() {
        let d = fake_update(1, [9u8; 32], 14_250_000_000, -8, 1_700_000_000);
        let p = parse_price_update(&d).unwrap();
        assert_eq!(p.feed_id, [9u8; 32]);
        assert_eq!(p.price, 14_250_000_000);
        assert_eq!(p.conf, 42);
        assert_eq!(p.exponent, -8);
        assert_eq!(p.publish_time, 1_700_000_000);
    }

    /// Real devnet snapshot of Pyth's sponsored SOL/USD account
    /// 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE (taken 2026-12-04).
    #[test]
    fn parses_real_devnet_sol_feed() {
        use base64::Engine;
        let b64 = "IvEjY51+9M1gMUcENA3t3zcf1CRyFI8kjp0abRpesqw6zYt/1dayQwHvDYtv2izrpB2hXUCV0do5Kg0vjtDGx7wPTPrIwoC1bWL/8psBAAAACPsqAAAAAAD4////LAgSawAAAAArCBJrAAAAAAwKtpsBAAAAYQItAAAAAADM/oofAAAAAAA=";
        let d = base64::engine::general_purpose::STANDARD.decode(b64).unwrap();
        let p = parse_price_update(&d).unwrap();
        assert_eq!(
            hex_feed(&p.feed_id),
            "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d"
        );
        assert_eq!(p.price, 6_911_360_866); // $69.11
        assert_eq!(p.exponent, -8);
        assert_eq!(p.publish_time, 1_796_343_852);
        // $69.11 is below a $70 strike, not below $60
        assert!(is_below(p.price, p.exponent, 7_000, -2).unwrap());
        assert!(!is_below(p.price, p.exponent, 6_000, -2).unwrap());
    }

    fn hex_feed(b: &[u8; 32]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    #[test]
    fn rejects_partial_update() {
        let d = fake_update(0, [9u8; 32], 1, -8, 1);
        assert!(parse_price_update(&d).is_err());
    }

    #[test]
    fn rejects_wrong_discriminator() {
        let mut d = fake_update(1, [9u8; 32], 1, -8, 1);
        d[0] ^= 1;
        assert!(parse_price_update(&d).is_err());
    }

    #[test]
    fn compares_across_exponents() {
        // $142.50 (e-8) vs strike $150 (e-2)
        assert!(is_below(14_250_000_000, -8, 15_000, -2).unwrap());
        // $150.00 is not below $150
        assert!(!is_below(15_000_000_000, -8, 15_000, -2).unwrap());
        // $151 not below $150, same expo
        assert!(!is_below(15_100_000_000, -8, 15_000_000_000, -8).unwrap());
    }
}
