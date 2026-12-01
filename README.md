# Furetti

Fino a tre furetti animati che vivono sul desktop di Windows. Hanno una casa tutta loro e, quando la riduci, escono a esplorare lo schermo.

## Cosa fanno

- Camminano su ogni superficie: fondo, pareti e soffitto dello schermo, e su tutti i lati delle finestre aperte, anche a testa in giù.
- Passano da un monitor all'altro e si arrampicano se il passaggio è più in alto.
- Se li accarezzi troppo a lungo ti rubano il cursore (Esc per riprenderlo).
- Si salutano, si rincorrono, fanno la danza di guerra e dormono vicini.
- Quando hanno fame mostrano un biscotto sopra la testa e vengono a chiederlo.
- Puoi dargli da mangiare, farli giocare o metterli a nanna dalla casa, col clic destro su di loro o dall'icona vicino all'orologio.

## Avvio

```
npm install
npm start
```

Oppure doppio clic su `start.bat` dopo `npm install`.

## Chiudere

- **Solo la casa:** X della casa, poi "Chiudi la casa". I furetti restano sul desktop.
- **Tutto:** X della casa, poi "Chiudi tutto"; oppure clic destro su un furetto o sull'icona vicino all'orologio, poi "Chiudi tutto". I furetti spariscono e il programma si chiude.

Richiede Windows: il movimento del cursore e l'elenco delle finestre usano le API Win32 tramite [koffi](https://koffi.dev).
