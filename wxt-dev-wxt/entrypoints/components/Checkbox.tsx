import { ChangeEvent, ReactNode } from "react";

interface CheckboxProps {
    checked: boolean;
    onChange: (e: ChangeEvent<HTMLInputElement>) => void;
    name: string;
    // Needed when another checkbox in the popup could have the same name:
    // ids must be unique for the label.
    id?: string;
    // Shown before the label: a store's badge.
    leading?: ReactNode;
    // Optional content rendered after the label, flush to the row's right edge.
    trailing?: ReactNode;
}

function Checkbox({ checked, onChange, name, id, leading, trailing }: CheckboxProps) {
    const inputId = id ?? `${name}-checkbox`;
    return <span className="check-row">
        <input type="checkbox" id={inputId} checked={checked} onChange={onChange}/>
        <label htmlFor={inputId}>{leading}{name}</label>
        {trailing}
    </span>;
}

export default Checkbox;
