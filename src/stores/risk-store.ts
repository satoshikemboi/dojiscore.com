import { action, comparer, makeObservable, observable, reaction } from 'mobx';
import { transaction_elements } from '../constants/transactions';

const STORAGE_KEY = 'dojiscore_risk_settings';

export type TRiskSettings = {
    is_enabled: boolean;
    max_loss: number; // stop when the run's loss reaches this (0 = off)
    take_profit: number; // stop when the run's profit reaches this (0 = off)
    max_stake: number; // stop after a trade whose stake exceeded this (0 = off)
    max_consecutive_losses: number; // stop after N losses in a row (0 = off)
};

type TRunResult = {
    profit: number;
    losses_in_a_row: number;
    last_stake: number;
};

const DEFAULTS: TRiskSettings = {
    is_enabled: false,
    max_loss: 0,
    take_profit: 0,
    max_stake: 0,
    max_consecutive_losses: 0,
};

const EMPTY_RESULT: TRunResult = { profit: 0, losses_in_a_row: 0, last_stake: 0 };

export default class RiskStore {
    root_store: any;
    settings: TRiskSettings = { ...DEFAULTS };
    triggered_reason = '';

    constructor(root_store: any) {
        makeObservable(this, {
            settings: observable,
            triggered_reason: observable,
            updateSetting: action.bound,
            resetSettings: action.bound,
            clearTrigger: action.bound,
            evaluate: action.bound,
        });
        this.root_store = root_store;
        this.settings = this.load();

        // Evaluate limits every time the current run's results change
        reaction(
            () => this.getRunResult(),
            result => this.evaluate(result),
            { equals: comparer.structural }
        );

        // Clear the "stopped by risk manager" message when a new run starts
        reaction(
            () => this.root_store.run_panel?.is_running,
            is_running => {
                if (is_running) this.clearTrigger();
            }
        );
    }

    getRunResult(): TRunResult {
        const { transactions, run_panel } = this.root_store;
        if (!transactions || !run_panel) return EMPTY_RESULT;

        const completed = transactions.transactions
            .filter(trx => trx.type === transaction_elements.CONTRACT && typeof trx.data === 'object')
            .map(trx => trx.data)
            .filter(contract => contract.is_completed && contract.run_id === run_panel.run_id)
            .sort((a, b) => Number(b.contract_id) - Number(a.contract_id)); // newest first

        const profit = completed.reduce((sum, c) => sum + (Number(c.profit) || 0), 0);

        let losses_in_a_row = 0;
        for (const c of completed) {
            if (Number(c.profit) > 0) break;
            losses_in_a_row += 1;
        }

        return {
            profit: Math.round(profit * 100) / 100,
            losses_in_a_row,
            last_stake: Number(completed[0]?.buy_price) || 0,
        };
    }

    evaluate(result: TRunResult) {
        const s = this.settings;
        const { run_panel } = this.root_store;
        if (!s.is_enabled || !run_panel?.is_running) return;

        let reason = '';
        if (s.max_loss > 0 && result.profit <= -s.max_loss) {
            reason = `Max loss of ${s.max_loss} reached (P/L: ${result.profit})`;
        } else if (s.take_profit > 0 && result.profit >= s.take_profit) {
            reason = `Take profit of ${s.take_profit} reached (P/L: ${result.profit})`;
        } else if (s.max_consecutive_losses > 0 && result.losses_in_a_row >= s.max_consecutive_losses) {
            reason = `${result.losses_in_a_row} consecutive losses`;
        } else if (s.max_stake > 0 && result.last_stake > s.max_stake) {
            reason = `Stake of ${result.last_stake} exceeded the max stake of ${s.max_stake}`;
        }

        if (reason) {
            this.triggered_reason = reason;
            run_panel.stopBot();
        }
    }

    clearTrigger() {
        this.triggered_reason = '';
    }

    load(): TRiskSettings {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : { ...DEFAULTS };
        } catch {
            return { ...DEFAULTS };
        }
    }

    save() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
        } catch {
            // storage unavailable, settings stay in memory only
        }
    }

    updateSetting<K extends keyof TRiskSettings>(key: K, value: TRiskSettings[K]) {
        this.settings[key] = value;
        this.save();
    }

    resetSettings() {
        this.settings = { ...DEFAULTS };
        this.save();
    }
}