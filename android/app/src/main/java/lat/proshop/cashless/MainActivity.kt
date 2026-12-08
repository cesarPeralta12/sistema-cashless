package lat.proshop.cashless

import android.nfc.NfcAdapter
import android.nfc.Tag
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels

class MainActivity : ComponentActivity(), NfcAdapter.ReaderCallback {
    private val model: AppModel by viewModels()
    private var adapter: NfcAdapter? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        adapter = NfcAdapter.getDefaultAdapter(this)
        model.hayNfc.value = adapter != null
        // Lector de QR de Google: respaldo cuando el NFC falla (lee el QR impreso en la manilla).
        model.escanear = { alLeer ->
            com.google.mlkit.vision.codescanner.GmsBarcodeScanning.getClient(this,
                com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions.Builder()
                    .setBarcodeFormats(com.google.mlkit.vision.barcode.common.Barcode.FORMAT_QR_CODE,
                        com.google.mlkit.vision.barcode.common.Barcode.FORMAT_CODE_128).build())
                .startScan()
                .addOnSuccessListener { b -> b.rawValue?.let(alLeer) }
                .addOnFailureListener { model.aviso.value = "No se pudo abrir el lector de QR: ${it.message}" }
        }
        setContent { CashlessApp(model) }
    }

    override fun onResume() {
        super.onResume()
        model.nfcActivo.value = adapter?.isEnabled == true
        // Modo lector: los toques llegan solo a esta app. Se aceptan todos los tipos de chip:
        // la manilla se identifica por el número de serie del chip (y se revisa NDEF para poder grabar el enlace).
        adapter?.enableReaderMode(
            this, this,
            NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or NfcAdapter.FLAG_READER_NFC_F or
                NfcAdapter.FLAG_READER_NFC_V or NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS,
            null,
        )
    }

    override fun onPause() {
        super.onPause()
        adapter?.disableReaderMode(this)
    }

    override fun onTagDiscovered(tag: Tag) {
        model.alLeerChip(tag)
    }
}
